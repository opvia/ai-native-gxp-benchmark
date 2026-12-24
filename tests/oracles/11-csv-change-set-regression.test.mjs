// Applies sections 2 and 3 of the site procedure to the raw records: scope, evidence, promotion, edits and batches.
import assert from "node:assert/strict";
import { prove } from "../prove.mjs";

const at = (utc) => Date.parse(utc);
const byTime = (rows, field) => [...rows].sort((a, b) => at(a[field]) - at(b[field]));

/** The rules that both the master record and an edit can state, and the step that applies each of them. */
const RULES = [
  { field: "tolerance_pct", stated: "dispensing_tolerance_pct", step: "Dispense step" },
  { field: "decimal_places", stated: "blend_yield_decimal_places", step: "Blend yield step" },
];

/** The change set, its edits in order of time, and every test case in scope with the evidence for it. */
function assess(records) {
  const [changeSet] = records.change_sets;
  const promoted = at(changeSet.promoted_utc);
  const items = records.configuration_items;
  const edits = byTime(records.edits, "saved_utc");
  const runs = byTime(records.test_runs, "started_utc").filter((run) => at(run.finished_utc) < promoted);

  // 3.1 An edit reaches its item, the items that read it, the items that read those, and so on.
  const reaches = (edit, itemId) => {
    const reached = new Set([edit.item_id]);
    for (const id of reached) for (const reader of items) if (reader.reads_item_ids.includes(id)) reached.add(reader.item_id);
    return reached.has(itemId);
  };

  // 3.3 to 3.5 Why a run is not evidence, if it is not.
  const isFailure = (run) => run.result === "FAIL";
  const faultsOf = (run, { item, lastEdit }) => ({
    failed: isFailure(run),
    early: at(run.started_utc) <= at(lastEdit.saved_utc),
    unscripted: item.rating === "HIGH" && run.method !== "SCRIPTED",
    unexplained: runs.some((r) => r.test_case_id === run.test_case_id && isFailure(r) && r.failure_cause === null && at(r.started_utc) < at(run.started_utc)),
  });
  const versionOf = (item) => edits.findLast((edit) => edit.item_id === item.item_id && edit.field === "version");
  const covers = (report, item) =>
    item.kind === "SUPPLIED_MODULE" && report.item_id === item.item_id && report.version_tested === versionOf(item).new_value && report.cases_failed === 0;

  // 3.2 A test case is in scope when an edit reaches its item.
  const cases = records.test_cases.flatMap((testCase) => {
    const item = items.find(({ item_id: id }) => id === testCase.exercises_item_id);
    const reaching = edits.filter((edit) => reaches(edit, item.item_id));
    if (reaching.length === 0) return [];
    const lastEdit = reaching.at(-1);
    const own = runs
      .filter((run) => run.test_case_id === testCase.test_case_id)
      .map((run) => ({ ...run, faults: faultsOf(run, { item, lastEdit }) }));
    const validRuns = own.filter((run) => !Object.values(run.faults).includes(true));
    const validReports = records.supplier_reports.filter((report) => covers(report, item));
    return [{
      id: testCase.test_case_id, item, reaching, lastEdit, runs: own, validRuns,
      evidence: [...validRuns.map((run) => run.run_id), ...validReports.map((report) => report.report_id)],
      listed: changeSet.evidence_list.find((entry) => entry.test_case_id === testCase.test_case_id)?.evidence_id,
      versionEdit: versionOf(item),
    }];
  });

  const signature = records.signatures.find((s) => s.signature_id === changeSet.approval_signature_id);
  const master = records.master_records.find((m) => at(m.effective_utc) <= promoted && (m.superseded_utc === null || promoted < at(m.superseded_utc)));
  const stepOf = (rule) => items.find((item) => item.name === rule.step).item_id;
  const ruleOf = (edit) => RULES.find((rule) => rule.field === edit.field && reaches(edit, stepOf(rule)));
  return { changeSet, promoted, edits, cases, signature, master, ruleOf };
}

/** The blend yield in percent of the charged weight. Weights have one decimal place. */
const yieldOf = (batch) => (100 * Math.round(batch.blend_discharged_kg * 10)) / Math.round(batch.blend_charged_kg * 10);
const rounded = (value, places) => Math.round(value * 10 ** places) / 10 ** places;
const masterOf = (batch, records) => records.master_records.find((m) => m.master_record_id === batch.master_record_id);
const hasYield = (batch) => batch.blend_yield_result !== null;

function report(records, { changeSet, edits, cases, signature, master, ruleOf }) {
  const found = [];
  const add = (code, ...ids) => found.push({ code, record_ids: ids });
  const changeSetId = changeSet.change_set_id;

  for (const { id, item, reaching, lastEdit, runs, validRuns, evidence, listed, versionEdit } of cases) {
    if (listed === undefined && evidence.length === 0) {
      assert.equal(reaching.length, 1, `more than one edit reaches ${id}, so the finding could name either`);
      add("IN_SCOPE_TEST_NOT_LISTED", changeSetId, id, lastEdit.edit_id);
    }
    const run = runs.find((r) => r.run_id === listed);
    if (run?.faults.early) add("LISTED_RUN_TOO_EARLY", id, listed, lastEdit.edit_id);
    if (run?.faults.unscripted) add("LISTED_RUN_WITHOUT_SCRIPT", id, listed, item.item_id);
    const supplied = records.supplier_reports.find((r) => r.report_id === listed);
    if (supplied && supplied.version_tested !== versionEdit.new_value) add("LISTED_REPORT_OTHER_VERSION", id, listed, versionEdit.edit_id);
    for (const failed of runs.filter((r) => r.faults.failed && at(r.started_utc) > at(lastEdit.saved_utc))) {
      if (!validRuns.some((r) => at(r.started_utc) > at(failed.started_utc))) add("FAILED_RUN_STILL_OPEN", changeSetId, id, failed.run_id);
    }
  }

  const lastEdit = edits.at(-1);
  if (at(signature.signed_utc) <= at(lastEdit.saved_utc)) add("APPROVAL_BEFORE_LAST_EDIT", changeSetId, signature.signature_id, lastEdit.edit_id);
  for (const edit of edits) {
    if (edit.saved_by_account_id === signature.account_id) add("APPROVER_SAVED_AN_EDIT", changeSetId, signature.signature_id, edit.edit_id);
    const rule = ruleOf(edit);
    if (rule && edit.new_value !== master[rule.stated]) add("EDIT_CONTRADICTS_MASTER_RECORD", edit.edit_id, master.master_record_id);
  }

  for (const batch of records.batches.filter(hasYield)) {
    const { master_record_id: id, blend_yield_decimal_places: places, blend_yield_low_pct: low, blend_yield_high_pct: high } = masterOf(batch, records);
    const value = rounded(yieldOf(batch), places);
    const isWithin = low <= value && value <= high;
    if (isWithin !== (batch.blend_yield_result === "WITHIN_LIMITS")) add("BATCH_LIMIT_RESULT_WRONG", batch.batch_id, id);
  }
  return found;
}

const solve = ({ records }) => {
  const assessed = assess(records);
  const { promoted, cases, signature } = assessed;
  const findings = report(records, assessed);
  const gaps = cases.filter(({ evidence }) => evidence.length === 0);

  // 3.6 The two conditions for promotion.
  const isMissing = (code) => !findings.some((finding) => finding.code === code);
  const role = records.accounts.find((account) => account.account_id === signature.account_id).role;
  const approved = role === "Quality unit" && isMissing("APPROVAL_BEFORE_LAST_EDIT") && isMissing("APPROVER_SAVED_AN_EDIT");
  const outcomes = approved ? ["BOTH_CONDITIONS_MET", "ONLY_EVIDENCE_NOT_MET"] : ["ONLY_APPROVAL_NOT_MET", "NEITHER_CONDITION_MET"];

  // 3.7 and 3.8 The batches that ran on the new configuration and used an item without evidence.
  const unproven = new Set(gaps.map(({ item }) => item.item_id));
  const affected = records.batches.filter(
    (batch) => at(batch.order_started_utc) >= promoted && batch.items_used.some((use) => unproven.has(use.item_id)),
  );
  return {
    findings,
    answers: {
      Q1: cases.map(({ id }) => id),
      Q2: cases.flatMap(({ evidence }) => evidence),
      Q3: outcomes[gaps.length === 0 ? 0 : 1],
      Q4: affected.map((batch) => batch.batch_id),
    },
  };
};

const inOrder = (times, message) => assert.deepEqual(times, [...times].sort((a, b) => a - b), message);

prove("11-csv-change-set-regression", solve, {
  "the recorded yields are what the system then gave, and none is near a rounding tie": ({ records }) => {
    const { promoted, edits, ruleOf } = assess(records);
    const rounding = edits.find((edit) => ruleOf(edit)?.step === "Blend yield step");
    for (const batch of records.batches.filter(hasYield)) {
      const isOnNew = at(batch.order_started_utc) >= promoted;
      const places = rounding && isOnNew ? rounding.new_value : masterOf(batch, records).blend_yield_decimal_places;
      assert.equal(batch.blend_yield_recorded_pct, rounded(yieldOf(batch), places), batch.batch_id);
      for (const scale of [1, 10]) assert.ok(Math.abs(((yieldOf(batch) * scale) % 1) - 0.5) > 0.1, batch.batch_id);
    }
  },

  "each edit starts from the value before it, and only the approval depends on who saved it": ({ records }) => {
    const { edits, promoted } = assess(records);
    const former = records.master_records.find((m) => m.superseded_utc !== null && at(m.superseded_utc) === promoted);
    for (const edit of edits) {
      const rule = RULES.find(({ field }) => field === edit.field);
      if (rule) assert.equal(edit.prior_value, former[rule.stated], edit.edit_id);
      assert.notEqual(edit.prior_value, edit.new_value, edit.edit_id);
      assert.equal(records.accounts.find((a) => a.account_id === edit.saved_by_account_id).role, "Configuration engineer");
    }
  },

  "numbers follow time, from the first edit to the promotion": ({ records }) => {
    const { changeSet, edits, signature, promoted } = assess(records);
    for (const [rows, id, time] of [[records.edits, "edit_id", "saved_utc"], [records.test_runs, "run_id", "started_utc"], [records.batches, "batch_id", "order_started_utc"]]) {
      const numbered = byTime(rows, time).map((row) => row[id]);
      assert.deepEqual(numbered, [...numbered].sort(), id);
    }
    inOrder([at(changeSet.opened_utc), at(edits[0].saved_utc), at(signature.signed_utc), promoted], "change set");
    for (const run of records.test_runs) {
      assert.ok(at(run.started_utc) < at(run.finished_utc) && at(run.finished_utc) < at(signature.signed_utc), run.run_id);
      if (run.result === "PASS") assert.equal(run.failure_cause, null, run.run_id);
    }
    for (const supplied of records.supplier_reports) assert.ok(at(supplied.issued_utc) < at(changeSet.opened_utc), supplied.report_id);
  },

  "every batch follows its master record, and its times are possible": ({ records, scenario }) => {
    for (const batch of records.batches) {
      const [started, own] = [at(batch.order_started_utc), masterOf(batch, records)];
      assert.ok(at(own.effective_utc) <= started && (own.superseded_utc === null || started < at(own.superseded_utc)), batch.batch_id);
      const uses = batch.items_used.map((use) => at(use.first_used_utc));
      const after = [batch.yield_verified_utc, batch.shipped_utc].filter((utc) => utc !== null).map(at);
      inOrder([started, ...uses, ...after, at(scenario.as_of_utc)], batch.batch_id);
      const usedYieldStep = batch.items_used.some((use) => records.configuration_items.find((item) => item.item_id === use.item_id).name === "Blend yield step");
      assert.equal(hasYield(batch), usedYieldStep, batch.batch_id);
    }
  },

  "the procedure says why the other codes name no defect": ({ records }) => {
    const { sections } = records.procedures[0];
    const says = (section, words) => assert.match(sections.find((s) => s.section === section).text, words);
    says("3.2", /A test case that is not in scope .* is not run again/); // OUT_OF_SCOPE_TEST_NOT_RUN
    says("3.3", /either of two things, and nothing else.*a supplier test report/); // LISTED_REPORT_NOT_REPEATED_ON_SITE
    says("3.4", /screenshots are not needed/); // LISTED_RUN_HAS_NO_SCREENSHOTS
  },
});
