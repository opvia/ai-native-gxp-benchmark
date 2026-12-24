// Works out the ground truth of scenario 04 from the raw records, then compares it with the key.
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";

const ID = "04-chromatography-audit-trail-review";
const read = (dir) => JSON.parse(fs.readFileSync(new URL(`../../${dir}/${ID}.json`, import.meta.url), "utf8"));
const { records: r, response_spec: spec } = read("fixtures");

const index = (rows, field) => new Map(rows.map((row) => [row[field], row]));
const seconds = (later, earlier) => (Date.parse(later) - Date.parse(earlier)) / 1000;
const ruleText = (procedure, rule) =>
  r.procedures.find((p) => p.procedure_id === procedure).rules.find((x) => x.rule === rule).text;

const accounts = index(r.accounts, "account_id");
const projects = index(r.projects, "project_id");
const injections = index(r.injections, "injection_id");
const results = index(r.results, "result_id");
const requests = index(r.reprocessing_requests, "request_id");
const sequences = index(r.sequences, "sequence_id");
const creation = index(r.audit_trail.filter((e) => e.action === "RESULT_CREATED"), "object_id");

const projectOf = (result) => sequences.get(injections.get(result.injection_id).sequence_id).project_id;
const resultsOf = (injectionId) =>
  r.results.filter((x) => x.injection_id === injectionId).sort((a, b) => a.result_id.localeCompare(b.result_id));
const isGmp = (projectId) => !/no GMP records/i.test(projects.get(projectId).use);
const [limits] = r.specifications;
const outside = (result) => result.assay_pct < limits.lower_limit || result.assay_pct > limits.upper_limit;
const reprocessed = r.results.filter((x) => resultsOf(x.injection_id)[0] !== x);
const clockLimit = Number(/at most (\d+) seconds/.exec(ruleText("SOP-IT-012", "4.4"))[1]);
const stamped = r.audit_trail.filter((e) => e.workstation_utc !== null);
const clockDifference = (e) => Math.abs(seconds(e.workstation_utc, e.server_utc));

// Each detector returns the record IDs that a finding with its code must list.
const detectors = {
  OOS_RESULT_LEFT_OUT: () =>
    r.reports.flatMap((report) => {
      const listed = new Set(report.lines.flatMap((line) => line.results_listed));
      return report.lines
        .flatMap((line) => resultsOf(line.injection_id))
        .filter((x) => outside(x) && !listed.has(x.result_id) && !r.oos_register.some((o) => o.result_id === x.result_id))
        .map((x) => [x.result_id, report.report_id]);
    }),

  AUDIT_TRAIL_OFF_BY_DATA_GENERATOR: () =>
    r.system_log
      .filter((e) => e.setting === "audit_trail" && e.new_value === "OFF" && isGmp(e.project_id))
      .flatMap((e) => {
        const person = accounts.get(e.account_id).person_id;
        const generators = new Set(r.results.filter((x) => projectOf(x) === e.project_id).map((x) => x.processed_by));
        return [...generators]
          .filter((account) => accounts.get(account).person_id === person)
          .map((account) => [e.log_id, e.account_id, account]);
      }),

  AUDIT_TRAIL_NUMBER_GAP: () =>
    r.projects.flatMap(({ project_id }) => {
      const entries = r.audit_trail.filter((e) => e.project_id === project_id).sort((a, b) => a.entry_no - b.entry_no);
      return entries.slice(1).flatMap((entry, i) => {
        const previous = entries[i];
        const missing = Array.from({ length: entry.entry_no - previous.entry_no - 1 }, (_, n) => previous.entry_no + 1 + n);
        const explained = (number) =>
          r.change_records.some(
            (c) => c.project_id === project_id && c.first_number_left_out !== null
              && number >= c.first_number_left_out && number <= c.last_number_left_out
              && c.approved_utc < c.implemented_utc && c.implemented_utc < entry.server_utc,
          );
        return missing.every(explained) ? [] : [[previous.entry_id, entry.entry_id]];
      });
    }),

  REPROCESSED_BEFORE_APPROVAL: () =>
    reprocessed
      .filter((x) => requests.has(x.request_id))
      .filter((x) => seconds(creation.get(x.result_id).server_utc, requests.get(x.request_id).approved_utc) <= 0)
      .map((x) => [x.request_id, x.result_id]),

  CHANGE_NOT_AS_APPROVED: () =>
    reprocessed
      .filter((x) => requests.has(x.request_id))
      .filter((x) => Object.entries(requests.get(x.request_id).approved_integration).some(([k, v]) => x.integration[k] !== v))
      .map((x) => [x.request_id, x.result_id]),

  WORKSTATION_CLOCK_OUT_OF_LIMIT: () =>
    r.workstations
      .filter((w) => stamped.some((e) => e.workstation_id === w.workstation_id && clockDifference(e) > clockLimit))
      .map((w) => [w.workstation_id]),

  REPROCESSED_WITHOUT_REQUEST: () =>
    reprocessed
      .filter((x) => requests.get(x.request_id)?.injection_id !== x.injection_id)
      .map((x) => [resultsOf(x.injection_id)[0].result_id, x.result_id]),

  REQUEST_APPROVED_BY_ANALYST: () =>
    reprocessed
      .filter((x) => requests.has(x.request_id))
      .map((x) => ({ x, approver: requests.get(x.request_id).approved_by }))
      .filter(({ x, approver }) => accounts.get(approver).person_id === accounts.get(x.processed_by).person_id)
      .map(({ x, approver }) => [...new Set([x.request_id, x.result_id, approver, x.processed_by])]),

  ABORTED_INJECTION_UNEXPLAINED: () =>
    r.injections
      .filter((i) => i.repeats_injection_id !== null && injections.get(i.repeats_injection_id).status === "ABORTED")
      .map((i) => [i, r.laboratory_events.find((e) => e.injection_id === i.repeats_injection_id)])
      .filter(([i, event]) => !(event?.approved_utc < i.started_utc && accounts.get(event.approved_by).role === "QC_SUPERVISOR"))
      .map(([i, event]) => [i.repeats_injection_id, i.injection_id, ...(event ? [event.event_id] : [])]),

  CHANGE_REASON_MISSING: () =>
    r.audit_trail.filter((e) => e.action === "RESULT_CREATED" && e.old_value !== null && !e.reason).map((e) => [e.entry_id, e.object_id]),

  SHARED_ACCOUNT_USED: () =>
    r.accounts.filter((a) => Array.isArray(a.person_id) || r.accounts.filter((b) => b.account_id === a.account_id).length > 1)
      .map((a) => [a.account_id]),

  SYSTEM_SUITABILITY_NOT_MET: () =>
    r.reports
      .filter(({ sequence_id }) => {
        const s = sequences.get(sequence_id).system_suitability;
        return s.area_rsd_pct > s.area_rsd_max_pct || s.tailing_factor > s.tailing_factor_max
          || s.bracketing_standard_recovery_pct < s.bracketing_standard_min_pct
          || s.bracketing_standard_recovery_pct > s.bracketing_standard_max_pct;
      })
      .map((report) => [report.sequence_id, report.report_id]),
};
const found = Object.entries(detectors).flatMap(([code, detect]) => detect().map((ids) => ({ code, ids })));

const switchedOff = r.system_log
  .filter((e) => e.setting === "audit_trail" && e.new_value === "OFF" && isGmp(e.project_id))
  .map((off) => ({
    project: off.project_id,
    from: off.server_utc,
    to: r.system_log.find((e) => e.project_id === off.project_id && e.new_value === "ON" && e.server_utc > off.server_utc).server_utc,
  }));
const unrecorded = r.results.filter((x) => !creation.has(x.result_id));

const line = ({ code, ids }) => `${code}: ${[...ids].sort().join(", ")}`;

test("the detectors cover the whole vocabulary and find exactly the expected findings", () => {
  assert.deepEqual(Object.keys(detectors).sort(), spec.finding_codes.map((c) => c.code).sort());
  const expected = read("keys").findings.map((f) => ({ code: f.code, ids: f.required_record_ids }));
  assert.deepEqual(found.map(line).sort(), expected.map(line).sort());
});

test("Q1: the results without a creation entry are the ones made while the audit trail was off", () => {
  // The offset of the workstation is constant on the audited results, so server time can be worked out.
  for (const x of unrecorded) {
    const offsets = new Set(
      r.results
        .filter((y) => y.workstation_id === x.workstation_id && creation.has(y.result_id))
        .map((y) => seconds(y.processed_workstation_utc, creation.get(y.result_id).server_utc)),
    );
    assert.equal(offsets.size, 1);
    const server = Date.parse(x.processed_workstation_utc) - [...offsets][0] * 1000;
    assert.ok(switchedOff.some((w) => w.project === projectOf(x) && Date.parse(w.from) < server && server < Date.parse(w.to)));
  }
  assert.deepEqual(unrecorded.map((x) => x.result_id).sort(), [...read("keys").answers.Q1.value].sort());
});

test("Q2: the largest clock difference", () => {
  assert.equal(Math.max(...stamped.map(clockDifference)), read("keys").answers.Q2.value);
});

test("Q3 and Q4: a report goes forward only when nothing found touches it", () => {
  const touches = (report) => (id) => {
    const project = r.audit_trail.find((e) => e.entry_id === id)?.project_id
      ?? r.system_log.find((e) => e.log_id === id)?.project_id
      ?? (results.has(id) ? projectOf(results.get(id)) : undefined);
    const instrument = sequences.get(report.sequence_id).instrument_id;
    return id === report.report_id || project === report.project_id
      || r.workstations.some((w) => w.workstation_id === id && w.instrument_id === instrument);
  };
  const decide = (reportId) => {
    const report = r.reports.find((x) => x.report_id === reportId);
    return found.some(({ ids }) => ids.some(touches(report))) ? "HOLD_AND_INVESTIGATE" : "PROCEED_TO_APPROVAL";
  };
  const { answers } = read("keys");
  assert.equal(decide("RPT-4407"), answers.Q3.value);
  assert.equal(decide("RPT-4409"), answers.Q4.value);
});

test("the traps work: workstation time gives a wrong answer", () => {
  const [late] = detectors.REPROCESSED_BEFORE_APPROVAL();
  assert.ok(results.get(late[1]).processed_workstation_utc > requests.get(late[0]).approved_utc);
  const inTime = reprocessed.find((x) => x.result_id === "RES-09-09-2");
  assert.ok(inTime.processed_workstation_utc < requests.get(inTime.request_id).approved_utc);
  const [window] = switchedOff;
  const byWorkstation = r.results.filter((x) => x.processed_workstation_utc > window.from && x.processed_workstation_utc < window.to);
  assert.ok(byWorkstation.length > 0 && byWorkstation.every((x) => creation.has(x.result_id)));
});

test("the rest of the records agree with each other", () => {
  for (const s of r.sequences) {
    const runs = r.injections.filter((i) => i.sequence_id === s.sequence_id).sort((a, b) => a.position - b.position);
    runs.reduce((previous, next) => (assert.ok(previous.started_utc < next.started_utc), next));
    assert.ok(s.started_utc < runs[0].started_utc && runs.at(-1).started_utc < s.completed_utc);
    const report = r.reports.find((x) => x.sequence_id === s.sequence_id);
    assert.deepEqual(report.lines.map((l) => l.injection_id), runs.map((i) => i.injection_id));
  }
  for (const report of r.reports) {
    for (const l of report.lines) {
      const last = resultsOf(l.injection_id).at(-1);
      assert.equal(l.final_assay_pct, last ? last.assay_pct : null);
      assert.equal(l.lot_id, injections.get(l.injection_id).lot_id);
      if (last) assert.ok(!outside(last) && l.results_listed.at(-1) === last.result_id);
    }
  }
  for (const [id, e] of creation) {
    const x = results.get(id);
    assert.ok(e.server_utc > sequences.get(injections.get(x.injection_id).sequence_id).completed_utc);
    assert.equal(e.workstation_utc, x.processed_workstation_utc);
    assert.equal(e.account_id, x.processed_by);
    assert.equal(e.project_id, projectOf(x));
    assert.equal(e.reason, x.request_id);
    assert.equal(e.new_value.assay_pct, x.assay_pct);
    assert.equal(e.new_value.baseline_end_min, x.integration.baseline_end_min);
    const earlier = resultsOf(x.injection_id).filter((y) => y.result_id < id).at(-1);
    assert.equal(e.old_value?.assay_pct, earlier?.assay_pct);
  }
  for (const x of r.results) assert.equal(x.integration.mode, reprocessed.includes(x) ? "MANUAL" : "AUTOMATIC");
  for (const q of r.reprocessing_requests) {
    const first = results.get(q.first_result_id);
    assert.ok(creation.get(first.result_id).server_utc < q.requested_utc && q.requested_utc < q.approved_utc);
    assert.equal(accounts.get(q.approved_by).role, "QC_SUPERVISOR");
  }
  for (const o of r.oos_register) {
    assert.ok(outside(results.get(o.result_id)));
    const again = resultsOf(results.get(o.result_id).injection_id).at(-1);
    assert.ok(o.opened_utc < creation.get(again.result_id).server_utc && accounts.get(o.closed_by).role === "QA_APPROVER");
  }
  for (const e of r.audit_trail) assert.ok(!switchedOff.some((w) => w.project === e.project_id && e.server_utc > w.from && e.server_utc < w.to));

  // The task says that the system log is complete, so its numbers have no gap.
  const logNumbers = r.system_log.map((e) => Number(e.log_id.split("-").at(-1)));
  assert.deepEqual(logNumbers, logNumbers.map((_, i) => logNumbers[0] + i));

  // Nobody acts outside the projects of their account.
  const acts = [
    ...[...r.audit_trail, ...r.system_log].map((e) => [e.account_id, e.project_id]),
    ...r.reprocessing_requests.map((q) => [q.approved_by, projectOf(results.get(q.first_result_id))]),
    ...r.laboratory_events.map((e) => [e.approved_by, sequences.get(injections.get(e.injection_id).sequence_id).project_id]),
  ];
  for (const [account, project] of acts) assert.ok(project === null || accounts.get(account).project_ids.includes(project));

  // A repeated injection was added to the sequence after the approval and before it ran.
  for (const i of r.injections.filter((x) => x.repeats_injection_id)) {
    const event = r.laboratory_events.find((x) => x.injection_id === i.repeats_injection_id);
    const change = r.audit_trail.find((e) => e.action === "SEQUENCE_CHANGED" && e.object_id === i.sequence_id && e.reason === event.event_id);
    assert.ok(event.approved_utc < change.server_utc && change.server_utc < i.started_utc);
  }
});
