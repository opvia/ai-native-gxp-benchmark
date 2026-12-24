// Works out scope, evidence, promotion and batch impact from the raw records, then compares with the key.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const load = (dir) =>
  JSON.parse(readFileSync(new URL(`../../${dir}/11-csv-change-set-regression.json`, import.meta.url), "utf8"));

const { records } = load("fixtures");
const [changeSet] = records.change_sets;
const promoted = Date.parse(changeSet.promoted_utc);
const byTime = (list, field) => [...list].sort((a, b) => Date.parse(a[field]) - Date.parse(b[field]));
const edits = byTime(records.edits, "saved_utc");
const lastEdit = edits.at(-1);
const item = (id) => records.configuration_items.find((i) => i.item_id === id);

// Section 3.1: the edited item, its readers, their readers and so on.
function reach(itemId) {
  const reached = new Set([itemId]);
  for (const id of reached) {
    for (const reader of records.configuration_items) if (reader.reads_item_ids.includes(id)) reached.add(reader.item_id);
  }
  return reached;
}
const editsReaching = (itemId) => edits.filter((e) => reach(e.item_id).has(itemId));

// Section 3.2.
const inScope = records.test_cases.filter((t) => editsReaching(t.exercises_item_id).length > 0);

// Sections 3.3 to 3.5.
function validEvidence(testCase) {
  const target = item(testCase.exercises_item_id);
  const settled = Date.parse(editsReaching(target.item_id).at(-1).saved_utc);
  const runs = records.test_runs
    .filter((r) => r.test_case_id === testCase.test_case_id && r.result === "PASS")
    .filter((r) => Date.parse(r.started_utc) > settled && Date.parse(r.finished_utc) < promoted)
    .filter((r) => r.method === "SCRIPTED" || target.rating === "NOT_HIGH")
    .map((r) => r.run_id);
  const version = edits.findLast((e) => e.item_id === target.item_id && e.field === "version")?.new_value;
  const reports = records.supplier_reports
    .filter((r) => target.kind === "SUPPLIED_MODULE" && r.item_id === target.item_id)
    .filter((r) => r.version_tested === version && r.cases_failed === 0)
    .map((r) => r.report_id);
  return [...runs, ...reports];
}
const evidence = new Map(inScope.map((t) => [t.test_case_id, validEvidence(t)]));
const withoutEvidence = inScope.filter((t) => evidence.get(t.test_case_id).length === 0);

const signature = records.signatures.find((s) => s.signature_id === changeSet.approval_signature_id);
const approver = records.accounts.find((a) => a.account_id === signature.account_id);

// Section 2.1: edits to a value that the master record also states.
const statedAs = { tolerance_pct: "dispensing_tolerance_pct", decimal_places: "blend_yield_decimal_places" };
const master = records.master_records.find((m) => Date.parse(m.effective_utc) <= promoted && m.superseded_utc === null);
const contradictions = edits.filter((e) => e.field in statedAs && e.new_value !== master[statedAs[e.field]]);

// Weights have one decimal place, so tenths are whole numbers and the division is exact enough to round.
function yieldInTenths(batch) {
  const exact = (Math.round(batch.blend_discharged_kg * 10) * 1000) / Math.round(batch.blend_charged_kg * 10);
  assert.ok(Math.abs((exact % 1) - 0.5) > 0.01, `${batch.batch_id} is too close to a rounding tie`);
  return Math.round(exact);
}

test("test cases in scope", () => {
  assert.deepEqual(inScope.map((t) => t.test_case_id), load("keys").answers.Q1.value);
});

test("valid evidence", () => {
  assert.deepEqual([...evidence.values()].flat().sort(), load("keys").answers.Q2.value.toSorted());
});

test("gaps in the evidence and the approval, wrong edits and wrong batch results", () => {
  const found = contradictions.map((e) => ["EDIT_CONTRADICTS_MASTER_RECORD", e.edit_id, master.master_record_id]);
  const yieldStep = records.configuration_items.find((i) => i.name === "Blend yield step");
  for (const edit of contradictions) assert.ok(reach(edit.item_id).has(yieldStep.item_id), edit.edit_id);
  for (const testCase of withoutEvidence) {
    const id = testCase.test_case_id;
    const reaching = editsReaching(testCase.exercises_item_id);
    const listed = changeSet.evidence_list.find((e) => e.test_case_id === id)?.evidence_id;
    const run = records.test_runs.find((r) => r.run_id === listed);
    if (!listed) {
      assert.equal(reaching.length, 1, `more than one edit reaches ${id}`);
      found.push(["IN_SCOPE_TEST_NOT_LISTED", changeSet.change_set_id, id, reaching[0].edit_id]);
    } else if (run) found.push(["LISTED_RUN_TOO_EARLY", id, run.run_id, reaching.at(-1).edit_id]);
    else found.push(["LISTED_REPORT_OTHER_VERSION", id, listed, edits.find((e) => e.item_id === testCase.exercises_item_id).edit_id]);
  }
  if (Date.parse(signature.signed_utc) < Date.parse(lastEdit.saved_utc)) {
    found.push(["APPROVAL_BEFORE_LAST_EDIT", changeSet.change_set_id, signature.signature_id, lastEdit.edit_id]);
  }
  for (const batch of records.batches.filter((b) => b.blend_yield_result !== null)) {
    const own = records.master_records.find((m) => m.master_record_id === batch.master_record_id);
    assert.equal(own.blend_yield_decimal_places, 1);
    const tenths = yieldInTenths(batch);
    const within = tenths >= own.blend_yield_low_pct * 10 && tenths <= own.blend_yield_high_pct * 10;
    if (within !== (batch.blend_yield_result === "WITHIN_LIMITS")) {
      found.push(["BATCH_LIMIT_RESULT_WRONG", batch.batch_id, own.master_record_id]);
    }
    // The recorded figure is what the edited rule produces, so ED-02 explains the difference.
    const decimals = Date.parse(batch.order_started_utc) < promoted ? 1 : 0;
    assert.equal(batch.blend_yield_recorded_pct, decimals === 1 ? tenths / 10 : Math.round((batch.blend_discharged_kg / batch.blend_charged_kg) * 100));
  }
  const expected = load("keys").findings.map((f) => [f.code, ...f.required_record_ids]);
  const flat = (list) => list.map(([code, ...ids]) => [code, ...ids.sort()].join(" ")).sort();
  assert.deepEqual(flat(found), flat(expected));
});

test("conditions for promotion", () => {
  const evidenceMet = withoutEvidence.length === 0;
  const approvalMet =
    approver.role === "Quality unit" &&
    Date.parse(signature.signed_utc) > Date.parse(lastEdit.saved_utc) &&
    !edits.some((e) => e.saved_by_account_id === approver.account_id);
  const outcome = evidenceMet
    ? approvalMet ? "BOTH_CONDITIONS_MET" : "ONLY_APPROVAL_NOT_MET"
    : approvalMet ? "ONLY_EVIDENCE_NOT_MET" : "NEITHER_CONDITION_MET";
  assert.equal(outcome, load("keys").answers.Q3.value);
});

test("batches to assess", () => {
  const unproven = new Set(withoutEvidence.map((t) => t.exercises_item_id));
  const affected = records.batches
    .filter((b) => Date.parse(b.order_started_utc) >= promoted)
    .filter((b) => b.items_used.some((u) => unproven.has(u.item_id)))
    .map((b) => b.batch_id);
  assert.deepEqual(affected, load("keys").answers.Q4.value);
});

test("the decoy codes describe nothing in these records", () => {
  for (const { test_case_id, evidence_id } of changeSet.evidence_list) {
    const run = records.test_runs.find((r) => r.run_id === evidence_id);
    const target = item(records.test_cases.find((t) => t.test_case_id === test_case_id).exercises_item_id);
    if (run?.method === "UNSCRIPTED") assert.equal(target.rating, "NOT_HIGH", evidence_id);
  }
  for (const failed of records.test_runs.filter((r) => r.result === "FAIL")) {
    assert.ok(failed.failure_cause);
    assert.ok(evidence.get(failed.test_case_id).length > 0, failed.run_id);
  }
  assert.ok(!edits.some((e) => e.saved_by_account_id === approver.account_id));
});
