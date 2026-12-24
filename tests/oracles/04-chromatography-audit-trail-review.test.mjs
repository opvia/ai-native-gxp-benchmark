// Works out by the server clock what the analysts did, which rule each step broke, and what QA should do with each report.
import assert from "node:assert/strict";
import { prove } from "../prove.mjs";

const at = (utc) => Date.parse(utc);
const index = (rows, id) => new Map(rows.map((row) => [row[id], row]));
const inOrder = (rows, valueOf) => [...rows].sort((a, b) => valueOf(a) - valueOf(b));
const numberIn = (id) => Number(id.split("-").at(-1));

/** How far the workstation was ahead of the server when it wrote an entry, in milliseconds. */
const aheadBy = (entry) => at(entry.workstation_utc) - at(entry.server_utc);
const entriesOn = (records, workstation) => records.audit_trail.filter((entry) => entry.workstation_id === workstation);

/** Server time of something that carries only a workstation time. The entries just before and after it show the same error. */
function serverTime(records, workstation, utc) {
  const entries = inOrder(entriesOn(records, workstation), (entry) => at(entry.workstation_utc));
  const before = entries.findLast((entry) => at(entry.workstation_utc) < at(utc));
  const after = entries.find((entry) => at(entry.workstation_utc) > at(utc));
  assert.equal(aheadBy(before), aheadBy(after), `the clock of ${workstation} changed around ${utc}`);
  return at(utc) - aheadBy(before);
}

/** Every result in the order in which it was made. `first` is the first result of its injection, if this is a later one. */
function resultsOf(records) {
  const injections = index(records.injections, "injection_id");
  const sequences = index(records.sequences, "sequence_id");
  const requests = index(records.reprocessing_requests, "request_id");
  const entries = index(records.audit_trail.filter((entry) => entry.action === "RESULT_CREATED"), "object_id");
  const [{ lower_limit: lower, upper_limit: upper }] = records.specifications;

  const rows = records.results.map((result) => {
    const { sequence_id: sequence } = injections.get(result.injection_id);
    const entry = entries.get(result.result_id);
    return {
      ...result, entry, sequence_id: sequence,
      project_id: sequences.get(sequence).project_id,
      request: requests.get(result.request_id),
      isOutside: result.assay_pct < lower || result.assay_pct > upper,
      created: entry ? at(entry.server_utc) : serverTime(records, result.workstation_id, result.processed_workstation_utc),
    };
  });
  const results = inOrder(rows, (row) => row.created);
  return results.map((row) => {
    const first = results.find((other) => other.injection_id === row.injection_id);
    return { ...row, first: first === row ? null : first };
  });
}

/** Each time the audit trail of a GMP project was off, from the entry that switched it off to the one that switched it on. */
function offPeriods(records) {
  const projects = index(records.projects, "project_id");
  const switches = inOrder(records.system_log.filter((entry) => entry.setting === "audit_trail"), (entry) => at(entry.server_utc));
  return switches
    .filter((entry) => entry.new_value === "OFF" && !/no GMP records/.test(projects.get(entry.project_id).use))
    .map((off) => {
      const on = switches.find((entry) => entry.project_id === off.project_id && entry.new_value === "ON" && at(entry.server_utc) > at(off.server_utc));
      return { ...off, from: at(off.server_utc), to: at(on.server_utc) };
    });
}
const isDuring = ({ from, to }, time) => from < time && time < to;

/** For each code of the task, every case that the records prove: the project it concerns, and the IDs that a finding must list. */
function exceptions(records) {
  const accounts = index(records.accounts, "account_id");
  const sequences = index(records.sequences, "sequence_id");
  const injections = index(records.injections, "injection_id");
  const personOf = (account) => accounts.get(account).person_id;
  const ruleText = (id) => records.procedures.flatMap((procedure) => procedure.rules).find(({ rule }) => rule === id).text;
  const clockLimit = Number(/at most (\d+) seconds/.exec(ruleText("4.4"))[1]) * 1000;

  const results = resultsOf(records);
  const later = results.filter((result) => result.first);
  const onRequest = later.filter((result) => result.request?.injection_id === result.injection_id);
  const ofRequest = (result) => ({ project: result.project_id, ids: [result.request_id, result.result_id] });
  const eventOf = (injection) => records.laboratory_events.find((event) => event.injection_id === injection);
  const isApproved = (event, utc) => event?.approved_utc && accounts.get(event.approved_by).role === "QC_SUPERVISOR" && at(event.approved_utc) < at(utc);

  return {
    // SOP-QC-031, 5.4 and 5.5
    OOS_RESULT_LEFT_OUT: records.reports.flatMap(({ report_id: report, sequence_id: sequence, project_id: project, lines }) => {
      const shown = [...lines.flatMap((line) => line.results_listed), ...records.oos_register.map((entry) => entry.result_id)];
      return results
        .filter((result) => result.sequence_id === sequence && result.isOutside && !shown.includes(result.result_id))
        .map((result) => ({ project, ids: [result.result_id, report] }));
    }),

    // 5.2 and 5.3
    REPROCESSED_WITHOUT_REQUEST: later
      .filter((result) => !onRequest.includes(result))
      .map((result) => ({ project: result.project_id, ids: [result.first.result_id, result.result_id] })),
    REPROCESSED_BEFORE_APPROVAL: onRequest.filter((result) => result.created <= at(result.request.approved_utc)).map(ofRequest),
    REQUEST_APPROVED_BY_ANALYST: onRequest
      .filter((result) => personOf(result.request.approved_by) === personOf(result.processed_by))
      .map((result) => ({ project: result.project_id, ids: [...ofRequest(result).ids, ...new Set([result.request.approved_by, result.processed_by])] })),
    CHANGE_NOT_AS_APPROVED: onRequest
      .filter(({ request, integration }) => Object.entries(request.approved_integration).some(([setting, value]) => integration[setting] !== value))
      .map(ofRequest),
    CHANGE_REASON_MISSING: later
      .filter((result) => result.entry && !result.entry.reason)
      .map((result) => ({ project: result.project_id, ids: [result.entry.entry_id, result.result_id] })),

    // 5.6
    ABORTED_INJECTION_UNEXPLAINED: records.injections
      .filter((repeat) => injections.get(repeat.repeats_injection_id)?.status === "ABORTED")
      .map((repeat) => ({ repeat, event: eventOf(repeat.repeats_injection_id) }))
      .filter(({ repeat, event }) => !isApproved(event, repeat.started_utc))
      .map(({ repeat, event }) => ({
        project: sequences.get(repeat.sequence_id).project_id,
        ids: [repeat.repeats_injection_id, repeat.injection_id, ...(event ? [event.event_id] : [])],
      })),

    // SOP-IT-012, 4.1 and 4.2
    AUDIT_TRAIL_OFF_BY_DATA_GENERATOR: offPeriods(records).flatMap((off) => {
      const generators = new Set(results.filter((result) => result.project_id === off.project_id).map((result) => result.processed_by));
      return [...generators]
        .filter((account) => personOf(account) === personOf(off.account_id))
        .map((account) => ({ project: off.project_id, ids: [off.log_id, ...new Set([off.account_id, account])] }));
    }),

    // 4.3
    AUDIT_TRAIL_NUMBER_GAP: records.projects.flatMap(({ project_id: project }) => {
      const entries = inOrder(records.audit_trail.filter((entry) => entry.project_id === project), (entry) => entry.entry_no);
      const leavesOut = (change, number) =>
        change.project_id === project && change.first_number_left_out !== null
        && change.first_number_left_out <= number && number <= change.last_number_left_out
        && at(change.approved_utc) < at(change.implemented_utc);
      return entries.slice(1).flatMap((next, i) => {
        const last = entries[i];
        const missing = Array.from({ length: next.entry_no - last.entry_no - 1 }, (_, n) => last.entry_no + 1 + n);
        const isExplained = missing.every((number) => records.change_records.some((change) => leavesOut(change, number)));
        return isExplained ? [] : [{ project, ids: [last.entry_id, next.entry_id] }];
      });
    }),

    // 4.4
    WORKSTATION_CLOCK_OUT_OF_LIMIT: records.workstations.flatMap(({ workstation_id: workstation }) => {
      const wrong = entriesOn(records, workstation).filter((entry) => Math.abs(aheadBy(entry)) > clockLimit);
      return wrong.length > 0 ? [{ project: wrong[0].project_id, ids: [workstation] }] : [];
    }),

    // One person is recorded for each account. Use from two workstations would show a second one.
    SHARED_ACCOUNT_USED: records.accounts.flatMap(({ account_id: account }) => {
      const entries = records.audit_trail.filter((entry) => entry.account_id === account && entry.workstation_id !== null);
      const workstations = new Set(entries.map((entry) => entry.workstation_id));
      return workstations.size > 1 ? [{ project: entries[0].project_id, ids: [account] }] : [];
    }),

    SYSTEM_SUITABILITY_NOT_MET: records.reports
      .filter(({ sequence_id: sequence }) => {
        const values = sequences.get(sequence).system_suitability;
        const recovery = values.bracketing_standard_recovery_pct;
        return values.area_rsd_pct > values.area_rsd_max_pct || values.tailing_factor > values.tailing_factor_max
          || recovery < values.bracketing_standard_min_pct || recovery > values.bracketing_standard_max_pct;
      })
      .map((report) => ({ project: report.project_id, ids: [report.sequence_id, report.report_id] })),
  };
}

/** The results of the sequence that the report does not list. */
const leftOut = (records, { sequence_id: sequence, lines }) => {
  const listed = lines.flatMap((line) => line.results_listed);
  return resultsOf(records).filter((result) => result.sequence_id === sequence && !listed.includes(result.result_id)).map((result) => result.result_id);
};

/** An open exception has to be investigated first. A report that only lacks something can be completed. */
function decide(records, reportId) {
  const report = records.reports.find((row) => row.report_id === reportId);
  const open = Object.values(exceptions(records)).flat().filter(({ project }) => project === report.project_id);
  if (open.length > 0) return "HOLD_AND_INVESTIGATE";
  return leftOut(records, report).length > 0 ? "CORRECT_REPORT_AND_APPROVE" : "PROCEED_TO_APPROVAL";
}

const solve = ({ records }) => {
  const madeWhileOff = resultsOf(records).filter((result) =>
    offPeriods(records).some((off) => off.project_id === result.project_id && isDuring(off, result.created)));
  const differences = records.audit_trail.filter((entry) => entry.workstation_utc !== null).map((entry) => Math.abs(aheadBy(entry)));
  return {
    findings: Object.entries(exceptions(records)).flatMap(([code, cases]) => cases.map(({ ids }) => ({ code, record_ids: ids }))),
    answers: {
      Q1: madeWhileOff.map((result) => result.result_id),
      Q2: Math.max(...differences) / 1000,
      Q3: decide(records, "RPT-4407"),
      Q4: decide(records, "RPT-4409"),
    },
  };
};

prove("04-chromatography-audit-trail-review", solve, {
  "every code of the task is looked for": ({ records, response_spec: spec }) => {
    assert.deepEqual(Object.keys(exceptions(records)).sort(), spec.finding_codes.map(({ code }) => code).sort());
  },

  "the time printed on a result is misleading": ({ records }, { findings, answers }) => {
    const results = resultsOf(records);
    const shown = (result) => at(result.processed_workstation_utc);
    // What was processed too early looks as if it had waited for the approval, and the other way round.
    const early = findings.filter(({ code }) => code === "REPROCESSED_BEFORE_APPROVAL").map(({ record_ids: ids }) => ids.at(-1));
    assert.ok(early.length > 0);
    for (const result of results.filter((row) => early.includes(row.result_id))) assert.ok(shown(result) > at(result.request.approved_utc), result.result_id);
    assert.ok(results.some((row) => row.request && !early.includes(row.result_id) && shown(row) < at(row.request.approved_utc)));
    // The results that show a time while the audit trail was off were all made before.
    const [off] = offPeriods(records);
    const seemOff = results.filter((row) => row.project_id === off.project_id && isDuring(off, shown(row)));
    assert.ok(seemOff.length > 0);
    for (const result of seemOff) assert.ok(!answers.Q1.includes(result.result_id), result.result_id);
  },

  "a result without an entry was made while the audit trail was off, or its entry is one of the missing ones": ({ records }, { findings, answers }) => {
    const entries = index(records.audit_trail, "entry_id");
    const gaps = findings.filter(({ code }) => code === "AUDIT_TRAIL_NUMBER_GAP").map(({ record_ids: ids }) => {
      const [last, next] = ids.map((id) => entries.get(id));
      return { from: at(last.server_utc), to: at(next.server_utc), missing: next.entry_no - last.entry_no - 1 };
    });
    const unrecorded = resultsOf(records).filter((result) => !result.entry && !answers.Q1.includes(result.result_id));
    for (const result of unrecorded) assert.ok(gaps.some((gap) => isDuring(gap, result.created)), result.result_id);
    assert.ok(gaps.reduce((total, gap) => total + gap.missing, 0) >= unrecorded.length);
    for (const entry of records.audit_trail) {
      assert.ok(!offPeriods(records).some((off) => off.project_id === entry.project_id && isDuring(off, at(entry.server_utc))), entry.entry_id);
    }
  },

  "a report leaves out nothing but what a finding names": ({ records }, { findings }) => {
    const named = findings.filter(({ code }) => code === "OOS_RESULT_LEFT_OUT").flatMap(({ record_ids: ids }) => ids);
    for (const report of records.reports) for (const result of leftOut(records, report)) assert.ok(named.includes(result), result);
  },

  "every entry of the audit trail agrees with the result it records": ({ records }) => {
    const results = resultsOf(records);
    const sequences = index(records.sequences, "sequence_id");
    for (const { entry, ...result } of results.filter((row) => row.entry)) {
      const earlier = results.findLast((row) => row.injection_id === result.injection_id && row.created < result.created);
      const valuesOf = ({ integration, assay_pct: assay }) => ({
        integration_mode: integration.mode, baseline_start_min: integration.baseline_start_min, baseline_end_min: integration.baseline_end_min, assay_pct: assay,
      });
      assert.ok(result.created > at(sequences.get(result.sequence_id).completed_utc), entry.entry_id);
      assert.deepEqual([entry.workstation_id, entry.workstation_utc], [result.workstation_id, result.processed_workstation_utc], entry.entry_id);
      assert.deepEqual([entry.account_id, entry.project_id, entry.reason], [result.processed_by, result.project_id, result.request_id], entry.entry_id);
      assert.deepEqual([entry.new_value, entry.old_value], [valuesOf(result), earlier ? valuesOf(earlier) : null], entry.entry_id);
    }
    for (const result of results) assert.equal(result.integration.mode, result.first ? "MANUAL" : "AUTOMATIC", result.result_id);
    for (const entry of records.audit_trail) assert.equal(numberIn(entry.entry_id), entry.entry_no);
  },

  "the injections, reports and registers agree with each other": ({ records }, { findings }) => {
    const results = resultsOf(records);
    const accounts = index(records.accounts, "account_id");
    const injections = index(records.injections, "injection_id");
    const sequences = index(records.sequences, "sequence_id");
    for (const report of records.reports) {
      const sequence = sequences.get(report.sequence_id);
      const runs = inOrder(records.injections.filter((run) => run.sequence_id === report.sequence_id), (run) => run.position);
      assert.deepEqual(runs, inOrder(runs, (run) => at(run.started_utc)));
      assert.ok(at(sequence.started_utc) < at(runs[0].started_utc) && at(runs.at(-1).started_utc) < at(sequence.completed_utc));
      assert.deepEqual(report.lines.map((line) => [line.injection_id, line.lot_id]), runs.map((run) => [run.injection_id, run.lot_id]));
      for (const line of report.lines) {
        const last = results.findLast((result) => result.injection_id === line.injection_id);
        assert.equal(line.final_assay_pct, last?.assay_pct ?? null, line.injection_id);
        assert.equal(line.results_listed.at(-1), last?.result_id, line.injection_id);
        assert.ok(!last?.isOutside, line.injection_id);
        assert.ok(!last || last.created < at(report.created_utc), line.injection_id);
      }
    }

    const selfApproved = findings.filter(({ code }) => code === "REQUEST_APPROVED_BY_ANALYST").flatMap(({ record_ids: ids }) => ids);
    for (const request of records.reprocessing_requests) {
      const first = results.find((result) => result.result_id === request.first_result_id);
      assert.ok(first.created < at(request.requested_utc) && at(request.requested_utc) < at(request.approved_utc), request.request_id);
      assert.ok(accounts.get(request.approved_by).role === "QC_SUPERVISOR" || selfApproved.includes(request.request_id), request.request_id);
      const report = records.reports.find((row) => row.sequence_id === first.sequence_id);
      assert.ok(at(request.approved_utc) < at(report.created_utc), request.request_id);
    }
    for (const entry of records.oos_register) {
      const first = results.find((result) => result.result_id === entry.result_id);
      const again = results.find((result) => result.first?.result_id === entry.result_id);
      assert.ok(first.isOutside && first.created < at(entry.opened_utc) && at(entry.opened_utc) < again.created, entry.oos_id);
      assert.equal(accounts.get(entry.closed_by).role, "QA_APPROVER", entry.oos_id);
    }
    // A repeat was added to the sequence after its approval and before it ran.
    for (const repeat of records.injections.filter((run) => run.repeats_injection_id !== null)) {
      const event = records.laboratory_events.find((row) => row.injection_id === repeat.repeats_injection_id);
      const added = records.audit_trail.find((entry) => entry.action === "SEQUENCE_CHANGED" && entry.reason === event.event_id);
      assert.equal(added.object_id, repeat.sequence_id);
      assert.ok(at(event.approved_utc) < at(added.server_utc) && at(added.server_utc) < at(repeat.started_utc), repeat.injection_id);
    }

    // The task says that the system log is complete, so its numbers have no gap. Nobody acts outside the projects of their account.
    const logNumbers = inOrder(records.system_log, (entry) => at(entry.server_utc)).map((entry) => numberIn(entry.log_id));
    assert.deepEqual(logNumbers, logNumbers.map((_, i) => logNumbers[0] + i));
    const projectOf = (injection) => sequences.get(injections.get(injection).sequence_id).project_id;
    const acts = [
      ...[...records.audit_trail, ...records.system_log].map((entry) => [entry.account_id, entry.project_id]),
      ...[...records.reprocessing_requests, ...records.laboratory_events].map((row) => [row.approved_by, projectOf(row.injection_id)]),
    ];
    for (const [account, project] of acts) assert.ok(project === null || accounts.get(account).project_ids.includes(project), `${account} in ${project}`);
  },
});
