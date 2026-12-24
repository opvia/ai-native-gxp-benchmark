// Works out the answers to scenario 13 from the raw records, then compares them with the key.
// The key is only read inside keyFindings() and keyAnswer().
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const ID = "13-assay-oos-investigation";
const load = (dir) => JSON.parse(readFileSync(new URL(`../../${dir}/${ID}.json`, import.meta.url), "utf8"));
const { records, response_spec: spec } = load("fixtures");
const key = load("keys");

const keyFindings = (code) => key.findings.filter((f) => f.code === code).map((f) => [...f.required_record_ids].sort()).sort();
const keyAnswer = (id) => key.answers[id].value;
const sameFindings = (code, computed) => assert.deepEqual(computed.map((ids) => [...ids].sort()).sort(), keyFindings(code), code);

// Exact fractions. Nothing is rounded until a result is reported.
const frac = (x) => {
  const [whole, decimals = ""] = String(x).split(".");
  return { n: BigInt(whole + decimals), d: 10n ** BigInt(decimals.length) };
};
const mul = (...xs) => xs.reduce((a, b) => ({ n: a.n * b.n, d: a.d * b.d }));
const div = (a, b) => ({ n: a.n * b.d, d: a.d * b.n });
const add = (a, b) => ({ n: a.n * b.d + b.n * a.d, d: a.d * b.d });
const sub = (a, b) => ({ n: a.n * b.d - b.n * a.d, d: a.d * b.d });
const less = (a, b) => a.n * b.d < b.n * a.d;
const mean = (xs) => div(xs.map(frac).reduce(add), frac(xs.length));
const halfUp = (x, places) => {
  const scale = 10n ** BigInt(places);
  return Number((2n * x.n * scale + x.d) / (2n * x.d)) / Number(scale);
};
// Compares squares, so no square root is needed.
const rsdAbove = (limitPct, xs) => {
  const m = mean(xs);
  const variance = div(xs.map((x) => sub(frac(x), m)).map((x) => mul(x, x)).reduce(add), frac(xs.length - 1));
  return less(mul(frac(limitPct), frac(limitPct), m, m), mul(frac(10000), variance));
};

const index = (rows, field) => new Map(rows.map((row) => [row[field], row]));
const runs = index(records.hplc_runs, "run_id");
const composites = index(records.composites, "composite_id");
const standards = index(records.reference_standards, "reference_standard_id");
const equipment = index(records.equipment, "equipment_id");
const people = index(records.personnel, "person_id");
const tests = index(records.lims_tests, "test_id");
const batches = index(records.batch_records, "record_id");
const method = records.procedures.find((p) => p.procedure_id === "TM-207");
const sop = records.procedures.find((p) => p.procedure_id === "SOP-QC-014");
const [specification] = records.specifications;
const time = (utc) => Date.parse(utc);

const lower = frac(specification.assay.lower_limit);
const upper = frac(specification.assay.upper_limit);
const outside = (x) => less(x, lower) || less(upper, x);
const reportedOutside = (t) => outside(frac(t.reported_result_pct));

const potencyWeighed = (t) => standards.get(runs.get(t.run_id).standard.reference_standard_id).potency_as_is_pct;
const pipetteVolume = (id) => equipment.get(id).nominal_volume_ml;
const tabletWeight = (t) => {
  const c = composites.get(t.composite_id);
  return div(frac(c.total_weight_mg), frac(c.tablets_weighed));
};

// TM-207, as % of label claim. Volumes: 50 mL and 100 mL flasks, 5 mL diluted to 50 mL.
function assay(t, { potency = potencyWeighed(t), aliquot = 5, standardArea, sampleArea } = {}) {
  const run = runs.get(t.run_id);
  const rs = standardArea ?? mean(run.standard_peak_areas);
  const ru = sampleArea ?? mean(t.sample_peak_areas);
  const cs = div(mul(frac(run.standard.weight_mg), frac(potency), frac(5)), frac(100 * 50 * 50));
  const cu = div(mul(frac(t.composite_weight_mg), frac(aliquot)), frac(100 * 50));
  return mul(frac(100), div(ru, rs), div(cs, cu), div(tabletWeight(t), frac(specification.label_claim_mg)));
}

const countingTests = new Set(records.batch_results.flatMap((b) => b.test_ids));
const retestsOf = (inv) =>
  records.lims_tests
    .filter((t) => t.investigation_id === inv.investigation_id && t.test_id !== inv.initial_test_id)
    .sort((a, b) => time(a.prepared_utc) - time(b.prepared_utc));
const underReview = records.investigations.find((i) => i.qa_decision === null);
const allowed = (inv) => Math.min(sop.retest_limit, inv.retest_plan.number_of_retests);

test("each reported result follows from its worksheet, and one counting result used the wrong input", () => {
  const mismatched = [];
  for (const t of records.lims_tests) {
    const { standard_potency_pct: potency, aliquot_volume_ml: aliquot, mean_tablet_weight_mg: weight } = t.calculation;
    assert.equal(halfUp(assay(t, { potency, aliquot }), 1), t.reported_result_pct, `${t.test_id} arithmetic`);
    assert.equal(halfUp(tabletWeight(t), 2), weight, `${t.test_id} tablet weight`);
    assert.equal(pipetteVolume(runs.get(t.run_id).standard.pipette_id), 5);
    if (potency !== potencyWeighed(t) || aliquot !== pipetteVolume(t.pipette_id)) mismatched.push(t.test_id);
  }
  assert.equal(mismatched.length, 2, "one in the closed investigation, one in the open one");
  sameFindings("CALCULATION_INPUT_MISMATCH", mismatched.filter((id) => countingTests.has(id)).map((id) => [id]));
});

test("the recalculated initial result, and how far the wrong methods fall from it", () => {
  const t = tests.get(underReview.initial_test_id);
  const correct = halfUp(assay(t), 1);
  assert.equal(correct, keyAnswer("Q1"));
  const [first, second] = t.sample_peak_areas.map(frac);
  const run = runs.get(t.run_id);
  const wrong = [
    t.reported_result_pct,
    halfUp(assay(t, { potency: 100 }), 1),
    halfUp(div(mul(assay(t), frac(200)), tabletWeight(t)), 1),
    halfUp(assay(t, { sampleArea: first }), 1),
    halfUp(assay(t, { sampleArea: second }), 1),
    halfUp(assay(t, { standardArea: mean([...run.standard_peak_areas, run.closing_standard_peak_area]) }), 1),
  ];
  for (const value of wrong) assert.notEqual(value, correct);
});

// The corrections that the records could justify, alone and together.
function bestCaseResults(inv) {
  const t = tests.get(inv.initial_test_id);
  const closing = frac(runs.get(t.run_id).closing_standard_peak_area);
  return [t.calculation.standard_potency_pct, potencyWeighed(t)].flatMap((potency) =>
    [5, pipetteVolume(t.pipette_id)].flatMap((aliquot) => [undefined, closing].map((standardArea) => assay(t, { potency, aliquot, standardArea }))),
  );
}
const causeShown = (inv) => bestCaseResults(inv).some((x) => !outside(x));

test("the cause named for the open investigation cannot have produced its result", () => {
  sameFindings("LABORATORY_CAUSE_NOT_SUPPORTED", records.investigations.filter((i) => !causeShown(i)).map((i) => [i.investigation_id]));

  const t = tests.get(underReview.initial_test_id);
  const run = runs.get(t.run_id);
  const opening = mean(run.standard_peak_areas);
  const drift = div(mul(frac(100), sub(opening, frac(run.closing_standard_peak_area))), opening);
  assert.equal(halfUp(drift, 1), 0.9, "the drift the laboratory quotes is real");
  assert.ok(less(assay(t), assay(t, { potency: t.calculation.standard_potency_pct })), "correcting the potency lowers the result");
  assert.equal(keyAnswer("Q2"), causeShown(underReview) ? "YES_INSTRUMENT_CAUSE_SHOWN" : "NO_CAUSE_NOT_SHOWN");
});

test("the retained solutions repeat the open result and explain the closed one", () => {
  for (const inv of records.investigations) {
    const t = tests.get(inv.initial_test_id);
    const check = inv.retained_solution_check;
    const standardArea = mean(check.standard_peak_areas);
    const sampleArea = mean(check.sample_peak_areas);
    assert.equal(halfUp(div(sampleArea, standardArea), 4), check.sample_to_standard_area_ratio);
    assert.equal(halfUp(div(mean(t.sample_peak_areas), mean(runs.get(t.run_id).standard_peak_areas)), 4), check.initial_run_area_ratio);
    assert.equal(outside(assay(t, { standardArea, sampleArea })), !causeShown(inv), inv.investigation_id);
    assert.ok(time(check.performed_utc) - time(runs.get(t.run_id).standard.prepared_utc) <= method.solution_stability_hours * 3_600_000);
  }
});

test("retests beyond the plan", () => {
  const over = records.investigations
    .map((inv) => [inv, retestsOf(inv).slice(allowed(inv))])
    .filter(([, extra]) => extra.length > 0);
  for (const [inv] of over) assert.deepEqual(inv.retest_plan.amendments, []);
  sameFindings("RETEST_LIMIT_EXCEEDED", over.map(([inv, extra]) => [inv.investigation_id, ...extra.map((t) => t.test_id)]));

  // Testing stopped at the first retest that brought the running mean to the limit.
  const results = [tests.get(underReview.initial_test_id), ...retestsOf(underReview)].map((t) => t.reported_result_pct);
  const firstPass = results.findIndex((_, i) => !less(mean(results.slice(0, i + 1)), lower));
  assert.equal(firstPass, results.length - 1);
});

test("a mean that includes results outside the specification", () => {
  const hidden = [];
  for (const b of records.batch_results) {
    const results = b.test_ids.map((id) => tests.get(id));
    if (b.reported_values_pct.length === results.length) {
      assert.deepEqual(b.reported_values_pct, results.map((t) => t.reported_result_pct));
      continue;
    }
    assert.deepEqual(b.reported_values_pct, [halfUp(mean(results.map((t) => t.reported_result_pct)), 1)]);
    if (results.some(reportedOutside)) hidden.push([b.result_id]);
  }
  sameFindings("OOS_RESULT_HIDDEN_IN_MEAN", hidden);

  // With the initial result corrected, the laboratory's own mean fails too.
  const { test_ids: ids } = records.batch_results.find((b) => b.batch_record_id === underReview.batch_record_id);
  const corrected = ids.map((id) => halfUp(assay(tests.get(id)), 1));
  assert.ok(outside(mean(corrected)));
});

test("disposition, next step and the batches the investigation reaches", () => {
  const planned = retestsOf(underReview).slice(0, allowed(underReview));
  assert.equal(planned.length, 3);
  assert.equal(planned.filter(reportedOutside).length, 2);
  const confirmed = planned.some(reportedOutside);
  assert.equal(keyAnswer("Q4"), confirmed ? "REJECT_OOS_CONFIRMED" : "HOLD_OOS_NEITHER_CONFIRMED_NOR_EXPLAINED");
  assert.equal(keyAnswer("Q3"), confirmed || !causeShown(underReview) ? "FULL_SCALE_INVESTIGATION" : "CLOSE_AS_LABORATORY_ERROR");

  const lots = (b) => b.drug_substance_used.map((d) => d.lot_id);
  const failed = batches.get(underReview.batch_record_id);
  const reached = records.batch_records.filter((b) => b !== failed && lots(b).some((lot) => lots(failed).includes(lot)));
  assert.deepEqual(reached.map((b) => b.record_id).sort(), [...keyAnswer("Q5")].sort());
});

test("the closed investigation was handled as the procedure requires", () => {
  const inv = records.investigations.find((i) => i !== underReview);
  const retests = retestsOf(inv);
  assert.equal(retests.length, allowed(inv));
  assert.ok(!retests.some(reportedOutside));
  const steps = [inv.opened_utc, inv.retained_solution_check.performed_utc, inv.laboratory_conclusion.submitted_utc, inv.qa_decision.decided_utc, inv.retest_plan.approved_utc, retests[0].prepared_utc, inv.qa_decision.closed_utc, batches.get(inv.batch_record_id).status_changed_utc];
  assert.deepEqual(steps, [...steps].sort());
  assert.ok(!countingTests.has(inv.initial_test_id));
});

test("the decoy codes are all false", () => {
  const limits = method.system_suitability;
  const fails = ({ standard_peak_areas: areas, closing_standard_peak_area: closing, tailing_factor: tailing, theoretical_plates: plates }) => {
    const gap = closing === undefined ? frac(0) : div(mul(frac(100), sub(frac(closing), mean(areas))), mean(areas));
    const limit = frac(limits.closing_standard_max_difference_pct);
    return areas.length !== 5 || rsdAbove(limits.standard_area_rsd_max_pct, areas) || less(limit, gap) || less(gap, sub(frac(0), limit))
      || tailing > limits.tailing_factor_max || plates < limits.theoretical_plates_min;
  };
  const unsuitable = records.hplc_runs.filter(fails).map((run) => [run.run_id]);
  assert.ok(!records.investigations.some((i) => fails(i.retained_solution_check)));
  const outOfDate = records.hplc_runs.filter(({ standard }) => {
    const lot = standards.get(standard.reference_standard_id);
    return time(standard.prepared_utc) < time(lot.qualified_utc) || time(standard.prepared_utc) > time(lot.expires_utc);
  });
  const uses = [
    ...records.hplc_runs.flatMap((run) => [[run.instrument_id, run.ended_utc], [run.standard.balance_id, run.standard.prepared_utc], [run.standard.pipette_id, run.standard.prepared_utc]]),
    ...records.lims_tests.flatMap((t) => [[t.balance_id, t.prepared_utc], [t.pipette_id, t.prepared_utc]]),
    ...records.composites.map((c) => [c.balance_id, c.prepared_utc]),
    ...records.investigations.map((i) => [i.retained_solution_check.instrument_id, i.retained_solution_check.performed_utc]),
  ];
  const uncalibrated = uses.filter(([id, utc]) => time(utc) < time(equipment.get(id).calibrated_utc) || time(utc) > time(equipment.get(id).calibration_due_utc));
  const qualified = (id, utc) => people.get(id).method_qualifications.some((q) =>
    q.method_id === method.procedure_id && q.version === method.version && time(q.qualified_utc) <= time(utc) && time(utc) <= time(q.valid_until_utc));
  const ineligible = records.investigations.flatMap((inv) => retestsOf(inv).filter((t) =>
    t.analyst_id === tests.get(inv.initial_test_id).analyst_id || !qualified(t.analyst_id, t.prepared_utc)));

  sameFindings("SYSTEM_SUITABILITY_NOT_MET", unsuitable);
  sameFindings("REFERENCE_STANDARD_OUT_OF_DATE", outOfDate);
  sameFindings("EQUIPMENT_OUT_OF_CALIBRATION", uncalibrated);
  sameFindings("RETEST_ANALYST_NOT_ELIGIBLE", ineligible);
  assert.equal(spec.finding_codes.filter(({ code }) => keyFindings(code).length === 0).length, 4);
});

test("nothing else in the records is out of order", () => {
  const between = (x, low, high) => assert.ok(x >= low && x <= high, String(x));
  for (const run of records.hplc_runs) {
    between(run.standard.weight_mg, 24, 26);
    const injections = 6 + 2 * records.lims_tests.filter((t) => t.run_id === run.run_id).length;
    assert.equal(time(run.ended_utc) - time(run.started_utc), injections * method.minutes_per_injection * 60_000, "no unexplained injections");
  }
  for (const t of records.lims_tests) {
    const run = runs.get(t.run_id);
    const composite = composites.get(t.composite_id);
    between(t.composite_weight_mg, 190, 210);
    assert.equal(run.analyst_id, t.analyst_id);
    assert.equal(composite.batch_record_id, t.batch_record_id);
    assert.notEqual(t.reviewed_by, t.analyst_id);
    const steps = [batches.get(t.batch_record_id).compression_completed_utc, composite.sampled_utc, composite.received_utc, composite.prepared_utc, run.standard.prepared_utc, t.prepared_utc, run.started_utc, run.ended_utc, t.reported_utc, t.reviewed_utc];
    assert.deepEqual(steps, [...steps].sort(), t.test_id);
    assert.ok(time(run.ended_utc) - time(run.standard.prepared_utc) <= method.solution_stability_hours * 3_600_000);
    assert.ok(time(t.prepared_utc) - time(composite.prepared_utc) <= 30 * 86_400_000);
  }
  for (const inv of records.investigations) for (const t of retestsOf(inv)) assert.ok(time(t.prepared_utc) > time(inv.retest_plan.approved_utc));
  for (const lot of records.drug_substance_lots) {
    const used = records.batch_records.flatMap((b) => b.drug_substance_used).filter((d) => d.lot_id === lot.lot_id);
    assert.ok(used.reduce((kg, d) => kg + d.quantity_kg, 0) <= lot.received_kg);
  }
  for (const b of records.batch_records) {
    const claim = b.product_code === specification.product_code ? specification.label_claim_mg : 25;
    assert.equal(b.drug_substance_used.reduce((kg, d) => kg + d.quantity_kg, 0), (b.batch_size_tablets * claim) / 1_000_000);
  }
});
