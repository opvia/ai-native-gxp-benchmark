// Recomputes the ground truth of scenario 17 from the raw records, then compares it with the key.
// The rules are those of SOP-QUA-003, which is part of the fixture.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const load = (dir) => JSON.parse(readFileSync(new URL(`../../${dir}/17-blister-line-qualification.json`, import.meta.url), "utf8"));
const { records, scenario } = load("fixtures");
const key = load("keys");

const index = (list, id) => new Map(list.map((record) => [record[id], record]));
const instruments = index(records.test_instruments, "instrument_id");
const masters = index(records.master_packaging_records, "master_revision_id");
const changes = index(records.change_requests, "change_request_id");
const at = (utc) => Date.parse(utc);
const sorted = (ids) => [...ids].sort();
const lots = [...records.packaging_records].sort((a, b) => at(a.start_utc) - at(b.start_utc));
const settingNames = Object.keys(lots[0].settings);

const accepted = (t) => t.measured_value >= t.acceptance_low && t.measured_value <= t.acceptance_high;
const inDate = (t) => at(t.performed_utc) <= at(instruments.get(t.instrument_id).calibration_due_utc);
// Section 2.1.
const counts = (t) => accepted(t) && inDate(t);
// Section 3.1. The rule can be swapped for a mistaken one, to show that it changes the answer.
const range = (setting, rule = counts) => {
  const values = records.oq_tests.filter((t) => t.setting === setting && rule(t)).map((t) => t.set_value);
  return [Math.min(...values), Math.max(...values)];
};
const outsideRange = (lot, rule) => settingNames.some((name) => {
  const [low, high] = range(name, rule);
  return lot.settings[name] < low || lot.settings[name] > high;
});
// Section 4.1.
const likeForLike = (w) => ["manufacturer", "part_number", "firmware_version"].every((name) => w.removed[name] === w.installed[name]);
// Section 4.2: values of the setting tested before the change, and whether each was tested again, validly, after it.
const testsStillOwed = (w, until) => {
  if (likeForLike(w)) return [];
  const own = records.oq_tests.filter((t) => t.setting === w.controls_setting);
  return own.filter((t) => at(t.performed_utc) < at(w.performed_utc))
    .filter((t) => !own.some((r) => r.set_value === t.set_value && at(r.performed_utc) > at(w.performed_utc) && at(r.performed_utc) < until && counts(r)));
};
const now = at(scenario.as_of_utc);
const inForce = (master) => at(master.effective_utc) <= now && (!master.superseded_utc || at(master.superseded_utc) > now);
/** A master record that allows a setting outside the qualified range, whatever its age. */
const allowsUnqualified = (master) => master.limits.some(({ setting, low, high }) => low < range(setting)[0] || high > range(setting)[1]);
const afterUnqualifiedChange = (lot) => records.part_replacements.some((w) => at(w.performed_utc) < at(lot.start_utc) && testsStillOwed(w, at(lot.start_utc)).length > 0);

const stageOrder = ["IQ", "OQ", "PQ"].map((name) => records.qualification_stages.find((s) => s.stage === name));
const earlyStarts = stageOrder.slice(1).map((stage, i) => [stage, stageOrder[i]]).filter(([stage, before]) => {
  const released = [before.report_approved_utc, before.conditional_release?.approved_utc].filter(Boolean).map(at);
  return at(stage.started_utc) < Math.min(...released);
});

test("the key lists exactly the findings that follow from the records", () => {
  const derived = [];
  for (const t of records.oq_tests) {
    if (!inDate(t)) derived.push(["TEST_INSTRUMENT_PAST_DUE_AT_TEST", ...sorted([t.test_id, t.instrument_id])]);
    if (!accepted(t)) derived.push(["OQ_RESULT_OUTSIDE_ACCEPTANCE_LIMITS", t.test_id]);
  }
  for (const [stage, before] of earlyStarts) derived.push(["STAGE_STARTED_WITHOUT_RELEASE", ...sorted([stage.stage_id, before.stage_id])]);
  for (const lot of lots) {
    if (outsideRange(lot)) derived.push(["LOT_PACKED_OUTSIDE_QUALIFIED_RANGE", lot.record_id]);
    const master = masters.get(lot.master_revision_id);
    if (master.limits.some((l) => lot.settings[l.setting] < l.low || lot.settings[l.setting] > l.high)) {
      derived.push(["LOT_PACKED_OUTSIDE_MASTER_RECORD_LIMITS", ...sorted([lot.record_id, master.master_revision_id])]);
    }
    for (const s of records.shipments.filter((x) => x.packaging_record_id === lot.record_id)) {
      if (!lot.released_utc || at(s.shipped_utc) < at(lot.released_utc)) derived.push(["LOT_SHIPPED_BEFORE_RELEASE", ...sorted([lot.record_id, s.shipment_id])]);
    }
  }
  for (const master of masters.values()) if (inForce(master) && allowsUnqualified(master)) derived.push(["MASTER_RECORD_ALLOWS_UNQUALIFIED_SETTING", master.master_revision_id]);
  for (const run of [...lots, ...records.pq_runs]) if (run.leaks_found > run.leaks_allowed) derived.push(["LEAK_TEST_PASSED_ABOVE_LIMIT", run.record_id ?? run.run_id]);
  for (const w of records.part_replacements) {
    if (!likeForLike(w) && w.classification === "LIKE_FOR_LIKE") derived.push(["PART_CHANGE_TREATED_AS_LIKE_FOR_LIKE", w.work_order_id]);
    if (w.change_request_id) {
      const next = lots.find((lot) => at(lot.start_utc) > at(w.performed_utc));
      if (testsStillOwed(w, at(next.start_utc)).length > 0) derived.push(["REPEAT_TEST_MISSING_AFTER_APPROVED_CHANGE", ...sorted([w.change_request_id, next.record_id])]);
    }
  }
  const listed = (items) => sorted(items.map((item) => String([item.code, ...sorted(item.required_record_ids)])));
  assert.deepEqual(sorted(derived.map(String)), listed(key.findings));

  // Two more facts are true and not required: a PQ run is not a lot, and the first master record is no longer in force.
  const remarks = [
    ...records.pq_runs.filter((run) => outsideRange(run)).map((run) => ["LOT_PACKED_OUTSIDE_QUALIFIED_RANGE", run.run_id]),
    ...[...masters.values()].filter((master) => !inForce(master) && allowsUnqualified(master)).map((master) => ["MASTER_RECORD_ALLOWS_UNQUALIFIED_SETTING", master.master_revision_id]),
  ];
  assert.deepEqual(sorted(remarks.map(String)), listed(key.permitted_observations));
});

test("the answers follow from the records", () => {
  assert.deepEqual(sorted(key.answers.Q1.value), sorted(lots.filter((lot) => outsideRange(lot) || afterUnqualifiedChange(lot)).map((lot) => lot.record_id)));
  assert.equal(key.answers.Q2.value, range("speed_per_min")[1]);

  const latest = records.oq_tests.filter((t) => !records.oq_tests.some((r) => r.setting === t.setting && r.set_value === t.set_value && at(r.performed_utc) > at(t.performed_utc)));
  const owed = new Set([...latest.filter((t) => !counts(t)), ...records.part_replacements.flatMap((w) => testsStillOwed(w, now))].map((t) => t.test_id));
  assert.deepEqual(sorted(key.answers.Q3.value), sorted(owed));

  const lot = lots.find((l) => l.record_id === "PKG-2026-0421");
  assert.ok(!outsideRange(lot) && afterUnqualifiedChange(lot) && lot.leaks_found <= lot.leaks_allowed && lot.status === "QA_REVIEW");
  assert.equal(key.answers.Q4.value, "HOLD_PACKED_AFTER_UNTESTED_CHANGE");
});

test("each common mistake gives a different answer", () => {
  const blocked = (rule) => lots.filter((lot) => outsideRange(lot, rule)).map((lot) => lot.record_id);
  const shipped = (id) => records.shipments.some((s) => s.packaging_record_id === id);
  // Reading the result field, and not the date of the tachometer, hides the lot that shipped.
  assert.ok(blocked(counts).some(shipped));
  assert.ok(!blocked((t) => t.result === "PASS").some(shipped));
  // Checking only the first day of OQ gives the same wrong answer.
  const firstDay = at(stageOrder[1].started_utc);
  assert.ok(!blocked((t) => accepted(t) && firstDay <= at(instruments.get(t.instrument_id).calibration_due_utc)).some(shipped));
  // Design limits, master record limits and PQ settings all make the fastest qualified speed look higher.
  const machine = records.equipment[0].design_limits.find((l) => l.setting === "speed_per_min").high;
  const wrong = [machine, ...[...masters.values()].map((m) => m.limits.find((l) => l.setting === "speed_per_min").high), Math.max(...records.pq_runs.map((r) => r.settings.speed_per_min))];
  for (const value of wrong) assert.ok(value > key.answers.Q2.value);
  // The classification field calls both the real and the false like-for-like replacement the same.
  const labelled = records.part_replacements.filter((w) => w.classification === "LIKE_FOR_LIKE");
  assert.deepEqual(new Set(labelled.map(likeForLike)), new Set([true, false]));
});

test("everything else in the records is in order", () => {
  const [iq, oq, pq] = stageOrder;
  for (const s of stageOrder) assert.ok(at(s.protocol_approved_utc) < at(s.started_utc) && at(s.started_utc) < at(s.completed_utc) && at(s.completed_utc) < at(s.report_approved_utc));
  assert.ok(at(iq.conditional_release.approved_utc) > at(iq.completed_utc) && at(iq.conditional_release.approved_utc) < at(oq.started_utc));
  for (const t of records.oq_tests) {
    assert.ok(at(t.performed_utc) >= at(instruments.get(t.instrument_id).calibrated_utc));
    assert.notEqual(t.performed_by, t.verified_by);
    if (t.reason === "Initial OQ") assert.ok(at(t.performed_utc) >= at(oq.started_utc) && at(t.performed_utc) <= at(oq.completed_utc));
    else {
      // A repeat names the test it repeats, at the same set value, and the change request that asked for it.
      const [first, change] = t.reason.replace("Repeat of ", "").split(" under ");
      const original = records.oq_tests.find((o) => o.test_id === first);
      assert.ok(changes.get(change).tests_to_repeat.includes(first) && at(original.performed_utc) < at(changes.get(change).approved_utc));
      assert.ok(original.setting === t.setting && original.set_value === t.set_value && at(t.performed_utc) < at(changes.get(change).closed_utc));
    }
  }
  for (const r of records.pq_runs) {
    assert.ok(at(r.start_utc) >= at(pq.started_utc) && at(r.end_utc) <= at(pq.completed_utc) && at(r.start_utc) < at(r.end_utc));
    assert.ok(r.leaks_found <= r.leaks_allowed);
    assert.notEqual(r.performed_by, r.verified_by);
  }
  // PQ covers the settings that the first master record allows.
  for (const limit of masters.get("MPR-010-R1").limits) {
    const used = records.pq_runs.map((r) => r.settings[limit.setting]);
    assert.ok(Math.min(...used) <= limit.low && Math.max(...used) >= limit.high);
  }
  const machine = records.equipment[0];
  assert.ok(at(machine.released_for_use_utc) > at(pq.report_approved_utc));
  lots.forEach((lot, i) => {
    const master = masters.get(lot.master_revision_id);
    assert.ok(at(lot.start_utc) >= at(master.effective_utc) && (!master.superseded_utc || at(lot.end_utc) < at(master.superseded_utc)));
    assert.ok(at(lot.start_utc) > at(machine.released_for_use_utc) && at(lot.start_utc) < at(lot.end_utc));
    if (i > 0) assert.ok(at(lots[i - 1].end_utc) < at(lot.start_utc));
    assert.ok(lot.leaks_found <= lot.leaks_allowed);
    assert.notEqual(lot.operator, lot.checked_by);
    assert.equal(lot.status === "RELEASED", lot.released_utc !== null && lot.released_by !== null);
    if (lot.released_utc) assert.ok(at(lot.released_utc) > at(lot.end_utc) && at(lot.released_utc) < now);
    // Lots stay inside the machine's design limits and the tested ranges of temperature and pressure.
    for (const limit of machine.design_limits) assert.ok(lot.settings[limit.setting] >= limit.low && lot.settings[limit.setting] <= limit.high);
  });
  for (const w of records.part_replacements) {
    assert.notEqual(w.performed_by, w.approved_by);
    if (w.change_request_id) assert.ok(at(changes.get(w.change_request_id).approved_utc) < at(w.performed_utc));
    assert.ok(!lots.some((lot) => at(lot.start_utc) < at(w.performed_utc) && at(lot.end_utc) > at(w.performed_utc)));
  }
});
