// Recomputes the ground truth of scenario 01 from the raw records, then compares it with the key.
// The rules are those of SOP-CAL-021, which is part of the fixture. Balance errors are handled in hundredths of a mg.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const load = (dir) => JSON.parse(readFileSync(new URL(`../../${dir}/01-balance-calibration-blast-radius.json`, import.meta.url), "utf8"));
const { records, scenario } = load("fixtures");
const key = load("keys");

const index = (list, id) => new Map(list.map((record) => [record[id], record]));
const balances = index(records.equipment_registry, "equipment_id");
const plans = index(records.interim_check_plans, "plan_id");
const weights = index(records.reference_weights, "weight_id");
const solutions = index(records.standard_solutions, "solution_id");
const shippedBatches = new Set(records.shipments.map((s) => s.batch_record_id));
const at = (utc) => Date.parse(utc);
const weeklyChecks = [...records.interim_checks].sort((a, b) => at(a.performed_utc) - at(b.performed_utc));
const sorted = (ids) => [...ids].sort();
const hundredths = (mg) => Math.round(mg * 100);

// Section 3.1: error is reading minus load.
const error = (p) => Math.round((p.reading_g - p.load_g) * 100000);
const tolerance = (balanceId, load) => hundredths(balances.get(balanceId).tolerances.find((t) => t.load_g === load).tolerance_mg);
const passes = (c) => c.as_found.every((p) => Math.abs(error(p)) <= tolerance(c.equipment_id, p.load_g));
const failures = records.calibration_records.filter((c) => !passes(c));
const failed = failures[0];

// Section 3.2: a check counts only if its limit is not wider than the tolerance.
const checkCounts = (check) => hundredths(plans.get(check.plan_id).limit_mg) <= tolerance(check.equipment_id, check.load_g);
const withinLimit = (check) => Math.abs(error(check)) <= hundredths(plans.get(check.plan_id).limit_mg);

// Section 5.1. The option accepts every passing check, to show that it changes the answer.
const opening = ({ anyCheck = false } = {}) => [
  ...records.calibration_records.filter(passes),
  ...records.interim_checks.filter((c) => withinLimit(c) && (anyCheck || checkCounts(c))),
].filter((r) => r.equipment_id === failed.equipment_id && at(r.performed_utc) < at(failed.performed_utc))
  .sort((a, b) => at(b.performed_utc) - at(a.performed_utc))[0];

// Section 5.2: every weighing that a batch record or laboratory test relies on, in grams, and the record that holds it.
const weighing = (id, holder, w) => ({ id, holder, balance: w.equipment_id, utc: w.weighed_utc, grams: w.weighed_g ?? w.weighed_mg / 1000 });
const reliesOn = [
  ...records.batch_records.flatMap((b) => b.weigh_steps.map((step) => weighing(b.record_id, b.record_id, step))),
  ...records.lims_tests.flatMap((t) => [
    weighing(t.test_id, t.test_id, t.sample_weighing),
    weighing(t.test_id, t.standard_solution_id, solutions.get(t.standard_solution_id)),
  ]),
];
const ownWeighing = (w) => w.holder === w.id;
const affected = (from = opening()) => reliesOn.filter((w) => w.balance === failed.equipment_id && at(w.utc) > at(from.performed_utc) && at(w.utc) < at(failed.performed_utc));
const scope = (list) => sorted(new Set(list.map((w) => w.id)));

// Section 5.3: straight line between the as-found loads on either side of the quantity.
const byLoad = (points) => points.sort((a, b) => a.load_g - b.load_g);
const foundErrors = byLoad(failed.as_found.map((p) => ({ load_g: p.load_g, mg: error(p) / 100 })));
const errorAt = (grams) => {
  const above = foundErrors.findIndex((p) => p.load_g > grams);
  assert.ok(above > 0, "the as-found loads must bracket the quantity");
  const [a, b] = [foundErrors[above - 1], foundErrors[above]];
  return a.mg + ((grams - a.load_g) / (b.load_g - a.load_g)) * (b.mg - a.mg);
};
const sop = records.procedures.find((p) => p.procedure_id === balances.get(failed.equipment_id).procedure_id);
const limitPct = Number(/([\d.]+) % of the quantity weighed/.exec(sop.sections.find((s) => s.section === "5.3").text)[1]);
const allowed = (w) => (limitPct / 100) * w.grams * 1000;
const fitForUse = (w) => Math.abs(errorAt(w.grams)) <= allowed(w);

// A straight line from zero through the largest load meets every other error, within the scatter of the readings.
const readsHighInProportion = (points) => {
  const perGram = points.at(-1).mg / points.at(-1).load_g;
  return perGram > 0 && points.every((p) => Math.abs(p.mg - perGram * p.load_g) <= 0.03);
};

test("one calibration fails, on one balance", () => {
  assert.equal(failures.length, 1);
  assert.equal(failed.calibration_id, "CAL-2026-0412");
});

test("the key lists exactly the findings that follow from the records", () => {
  const derived = [];
  const inScope = new Set(scope(affected()));
  for (const id of inScope) if (shippedBatches.has(id)) derived.push(["SHIPPED_BATCH_IN_SCOPE", id]);

  for (const t of records.lims_tests) {
    const throughStandard = affected().some((w) => w.id === t.test_id && !ownWeighing(w));
    if (throughStandard && t.sample_weighing.equipment_id !== failed.equipment_id) derived.push(["TEST_USED_AFFECTED_STANDARD_SOLUTION", ...sorted([t.test_id, t.standard_solution_id])]);
    const standard = solutions.get(t.standard_solution_id);
    if (at(t.sample_weighing.weighed_utc) > at(standard.expires_utc)) derived.push(["STANDARD_SOLUTION_EXPIRED_AT_USE", ...sorted([t.test_id, standard.solution_id])]);
  }
  for (const w of affected()) if (!fitForUse(w)) derived.push(["WEIGHING_NOT_FIT_FOR_USE", w.holder]);
  for (const w of reliesOn) {
    const last = records.calibration_records.filter((c) => c.equipment_id === w.balance && at(c.performed_utc) < at(w.utc)).sort((a, b) => at(b.performed_utc) - at(a.performed_utc))[0];
    if (at(w.utc) > at(last.next_due_utc)) derived.push(["BALANCE_USED_AFTER_CALIBRATION_DUE_DATE", ...sorted([w.balance, w.holder])]);
  }

  // The same balance reads high in proportion to the load again, after the CAPA was closed.
  const closedCapas = records.deviations_and_capas.filter((r) => r.record_type === "CAPA" && r.status === "CLOSED_EFFECTIVE");
  for (const capa of closedCapas.filter((r) => r.equipment_id === failed.equipment_id)) {
    const before = byLoad(capa.as_found_errors.map((p) => ({ load_g: p.load_g, mg: p.error_mg })));
    if (at(capa.closed_utc) < at(failed.performed_utc) && readsHighInProportion(before) && readsHighInProportion(foundErrors)) derived.push(["CLOSED_CAPA_DID_NOT_PREVENT_RECURRENCE", ...sorted([capa.record_id, failed.calibration_id])]);
  }
  for (const capa of closedCapas) {
    for (const plan of plans.values()) if (plan.introduced_by === capa.record_id && at(plan.effective_utc) > at(capa.closed_utc)) derived.push(["CAPA_CLOSED_BEFORE_ACTION_TOOK_EFFECT", ...sorted([capa.record_id, plan.plan_id])]);
  }
  // A batch leaves control at its release and again at each shipment.
  const wasOpen = (deviation, utc) => at(deviation.opened_utc) <= at(utc) && (!deviation.closed_utc || at(deviation.closed_utc) > at(utc));
  for (const b of records.batch_records.filter((x) => x.released_utc)) {
    const departures = [b.released_utc, ...records.shipments.filter((s) => s.batch_record_id === b.record_id).map((s) => s.shipped_utc)];
    for (const d of records.deviations_and_capas.filter((r) => b.linked_deviation_ids.includes(r.record_id))) {
      if (departures.some((utc) => wasOpen(d, utc))) derived.push(["BATCH_RELEASED_WITH_OPEN_DEVIATION", ...sorted([b.record_id, d.record_id])]);
    }
  }
  for (const plan of plans.values()) if (hundredths(plan.limit_mg) > tolerance(plan.equipment_id, plan.load_g)) derived.push(["CHECK_LIMIT_WIDER_THAN_TOLERANCE", plan.plan_id]);
  for (const check of records.interim_checks) if (!withinLimit(check)) derived.push(["CHECK_RECORDED_AS_PASS_OUTSIDE_LIMIT", ...sorted([check.check_id, check.plan_id])]);
  for (const deviation of records.deviations_and_capas.filter((r) => r.record_type === "DEVIATION" && !r.closed_utc && r.equipment_id !== failed.equipment_id)) {
    for (const b of records.batch_records) {
      if (inScope.has(b.record_id) && b.linked_deviation_ids.includes(deviation.record_id)) derived.push(["OPEN_DEVIATION_DOES_NOT_COVER_BALANCE", ...sorted([b.record_id, deviation.record_id])]);
    }
  }

  const listed = key.findings.map((f) => [f.code, ...sorted(f.required_record_ids)]);
  assert.deepEqual(sorted(derived.map(String)), sorted(listed.map(String)));
});

test("the answers follow from the records", () => {
  assert.equal(at(key.answers.Q1.value), at(opening().performed_utc));
  assert.deepEqual(sorted(key.answers.Q2.value), scope(affected()));

  // Q3: an offset would show at the smallest load too, and a linearity error would leave the line in the middle.
  assert.ok(readsHighInProportion(foundErrors) && foundErrors[0].mg < 0.05 * foundErrors.at(-1).mg);
  assert.equal(key.answers.Q3.value, "SENSITIVITY");

  const largest = affected().sort((a, b) => b.grams - a.grams)[0];
  assert.equal(key.answers.Q4.value, Number(errorAt(largest.grams).toFixed(1)));

  // Q5, section 5.4: investigate what is in scope, and assess a recall only if a weighing is not fit for use.
  const shipped = affected().filter((w) => shippedBatches.has(w.id));
  assert.ok(shipped.length > 0 && shipped.every(fitForUse));
  assert.equal(key.answers.Q5.value, "INVESTIGATE_WITHOUT_RECALL_ASSESSMENT");
});

test("each common mistake gives a different answer", () => {
  const right = scope(affected());
  // Taking the last passing weekly check as the last good result empties the scope.
  assert.deepEqual(scope(affected(opening({ anyCheck: true }))), []);
  // Tracing laboratory tests by the sample balance alone misses one.
  assert.notDeepEqual(scope(affected().filter(ownWeighing)), right);
  // Going by the date of the test, and not of the standard weighing, adds one that is clean.
  const usedInWindow = records.lims_tests.filter((t) => at(t.sample_weighing.weighed_utc) > at(opening().performed_utc) && solutions.get(t.standard_solution_id).equipment_id === failed.equipment_id);
  assert.ok(usedInWindow.some((t) => !right.includes(t.test_id)));
  // Applying the 100 g error to every quantity makes good laboratory weighings look 9.6 % wrong.
  const fixed = foundErrors.at(-1).mg;
  assert.ok(affected().some((w) => fixed > allowed(w)) && affected().every(fitForUse));
});

test("the readings of the weekly checks do not support a later window either", () => {
  for (const check of records.interim_checks) assert.ok(Math.abs(error(check)) > tolerance(check.equipment_id, check.load_g), check.check_id);
  // They drift steadily towards the as-found error, so there is no jump to date the failure by.
  const drift = weeklyChecks.map(error);
  drift.slice(1).forEach((value, i) => assert.ok(value > drift[i] && value - drift[i] <= 60));
  assert.ok(foundErrors.at(-1).mg >= drift.at(-1) / 100);
});

test("everything else in the records is in order", () => {
  const now = at(scenario.as_of_utc);
  const day = 86400000;
  const uncertainty = (weightId, load) => weights.get(weightId).expanded_uncertainty.find((u) => u.load_g === load).uncertainty_mg * 100;
  const inDate = (weightId, utc) => at(weights.get(weightId).calibrated_utc) < at(utc) && at(utc) < at(weights.get(weightId).due_utc);
  for (const c of records.calibration_records) {
    assert.ok(inDate(c.weight_id, c.performed_utc));
    for (const p of c.as_found) assert.ok(uncertainty(c.weight_id, p.load_g) * 4 <= tolerance(c.equipment_id, p.load_g));
    assert.notEqual(c.technician_id, c.reviewer_id);
    if (c === failed) assert.equal(c.next_due_utc, null);
    else assert.equal(c.next_due_utc.slice(0, 10), new Date(at(c.performed_utc) + balances.get(c.equipment_id).calibration_interval_days * day).toISOString().slice(0, 10));
  }
  assert.equal(balances.get(failed.equipment_id).status, "OUT_OF_SERVICE");
  weeklyChecks.forEach((c, i) => {
    assert.equal(new Date(c.performed_utc).getUTCDay(), 1, "the plan says Monday");
    if (i > 0) assert.equal(Math.round((at(c.performed_utc) - at(weeklyChecks[i - 1].performed_utc)) / day), 7);
    assert.equal(c.load_g, plans.get(c.plan_id).load_g);
    assert.equal(c.result, "PASS");
    assert.ok(inDate(plans.get(c.plan_id).weight_id, c.performed_utc));
    assert.ok(uncertainty(plans.get(c.plan_id).weight_id, c.load_g) * 4 <= tolerance(c.equipment_id, c.load_g));
  });
  for (const b of records.batch_records) {
    for (const s of b.weigh_steps) {
      assert.notEqual(s.operator_id, s.checked_by);
      assert.ok(Math.abs(s.weighed_g / s.target_g - 1) < 0.001);
      if (b.released_utc) assert.ok(at(s.weighed_utc) < at(b.released_utc) && at(b.released_utc) < at(failed.performed_utc));
    }
    assert.equal(b.status === "RELEASED", b.released_utc !== null && b.released_by !== null);
    const tests = records.lims_tests.filter((t) => t.lot_number === b.lot_number);
    if (b.released_utc) assert.ok(tests.length > 0 && tests.every((t) => at(t.reviewed_utc) < at(b.released_utc)));
    for (const s of records.shipments.filter((x) => x.batch_record_id === b.record_id)) assert.ok(at(s.shipped_utc) > at(b.released_utc));
  }
  for (const t of records.lims_tests) {
    assert.ok(t.result_pct >= t.specification_low_pct && t.result_pct <= t.specification_high_pct);
    assert.ok(at(solutions.get(t.standard_solution_id).weighed_utc) < at(t.sample_weighing.weighed_utc));
    assert.equal(t.status === "APPROVED", t.reviewer_id !== null && t.reviewed_utc !== null);
    assert.notEqual(t.analyst_id, t.reviewer_id);
  }
  for (const s of records.standard_solutions) assert.notEqual(s.prepared_by, s.checked_by);
  for (const w of reliesOn) assert.ok(at(w.utc) < now);
});
