// Calculates every assay result again from its raw data, then applies SOP-QC-014 to both investigations.
import assert from "node:assert/strict";
import { prove } from "../prove.mjs";

const BATCH = "EBR-2026-0512"; // the batch that the task asks about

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
/** By how many percent `x` lies below `reference`. Negative when it lies above. */
const percentBelow = (reference, x) => div(mul(frac(100), sub(reference, x)), reference);
/** Compares squares, so no square root is needed. */
const rsdAbove = (limitPct, xs) => {
  const m = mean(xs);
  const variance = div(xs.map((x) => sub(frac(x), m)).map((x) => mul(x, x)).reduce(add), frac(xs.length - 1));
  return less(mul(frac(limitPct), frac(limitPct), m, m), mul(frac(10000), variance));
};

const HOUR = 3_600_000;
const time = (utc) => Date.parse(utc);
const index = (rows, field) => new Map(rows.map((row) => [row[field], row]));

/** The records joined together, and what TM-207 and SOP-QC-014 make of them. */
function laboratory(records) {
  const [specification] = records.specifications;
  const { lower_limit: lower, upper_limit: upper } = specification.assay;
  const method = records.procedures.find((p) => p.procedure_id === specification.assay.method_id);
  const sop = records.procedures.find((p) => p.retest_limit !== undefined);
  const runs = index(records.hplc_runs, "run_id");
  const tests = index(records.lims_tests, "test_id");
  const composites = index(records.composites, "composite_id");
  const standards = index(records.reference_standards, "reference_standard_id");
  const equipment = index(records.equipment, "equipment_id");
  const people = index(records.personnel, "person_id");
  const batches = index(records.batch_records, "record_id");

  const isOutside = (pct) => pct < lower || pct > upper;
  const runOf = (test) => runs.get(test.run_id);
  const lotOf = (run) => standards.get(run.standard.reference_standard_id);
  const volumeOf = (pipetteId) => equipment.get(pipetteId).nominal_volume_ml;
  const tabletWeight = ({ composite_id: id }) => div(frac(composites.get(id).total_weight_mg), frac(composites.get(id).tablets_weighed));
  const areaRatio = ({ sample_peak_areas: sample, standard_peak_areas: standard }) => div(mean(sample), mean(standard));
  const initialRatio = (test) => areaRatio({ ...test, standard_peak_areas: runOf(test).standard_peak_areas });

  // TM-207, in % of label claim. Flasks of 50 mL and 100 mL, and 5 mL diluted to 50 mL.
  const assay = (test, { potency = lotOf(runOf(test)).potency_as_is_pct, aliquot = 5, weight = tabletWeight(test), ratio = initialRatio(test) } = {}) => {
    const cs = div(mul(frac(runOf(test).standard.weight_mg), frac(potency), frac(5)), frac(100 * 50 * 50));
    const cu = div(mul(frac(test.composite_weight_mg), frac(aliquot)), frac(100 * 50));
    return mul(frac(100), ratio, div(cs, cu), div(weight, frac(specification.label_claim_mg)));
  };
  const resultOf = (test) => halfUp(assay(test), 1);

  const retestsOf = ({ investigation_id: id }) =>
    records.lims_tests
      .filter((test) => test.investigation_id === id && test.purpose === "RETEST")
      .sort((a, b) => time(a.prepared_utc) - time(b.prepared_utc));
  const allowedRetests = ({ retest_plan: plan }) => Math.min(sop.retest_limit, plan.number_of_retests);

  /** What the event that the laboratory names leaves of the sample response: 4 mL of 5, or the closing standard against the opening ones. */
  const responseLeft = ({ initial_test_id: id, laboratory_conclusion: { cause } }) => {
    const test = tests.get(id);
    if (/pipette/.test(cause)) return div(frac(volumeOf(test.pipette_id)), frac(5));
    assert.match(cause, /^Loss of detector response/);
    return div(frac(runOf(test).closing_standard_peak_area), mean(runOf(test).standard_peak_areas));
  };
  /** The initial result as it would have been without that event, and as the retained solutions gave it later. */
  const withoutEvent = (investigation) => halfUp(div(assay(tests.get(investigation.initial_test_id)), responseLeft(investigation)), 1);
  const measuredAgain = (investigation) => halfUp(assay(tests.get(investigation.initial_test_id), { ratio: areaRatio(investigation.retained_solution_check) }), 1);
  /** Rule R2. The event is large enough, and the solutions comply once it no longer acts on them. */
  const isCauseShown = (investigation) => !isOutside(withoutEvent(investigation)) && !isOutside(measuredAgain(investigation));

  const { system_suitability: limits } = method;
  const isSuitable = ({ standard_peak_areas: areas, closing_standard_peak_area: closing, tailing_factor: tailing, theoretical_plates: plates }) => {
    const gap = closing === undefined ? frac(0) : percentBelow(mean(areas), frac(closing));
    const limit = frac(limits.closing_standard_max_difference_pct);
    const drifted = less(limit, gap) || less(gap, sub(frac(0), limit));
    return areas.length === 5 && !rsdAbove(limits.standard_area_rsd_max_pct, areas) && !drifted
      && tailing <= limits.tailing_factor_max && plates >= limits.theoretical_plates_min;
  };
  const isQualified = (personId, utc) =>
    people.get(personId).method_qualifications.some((q) =>
      q.method_id === method.procedure_id && q.version === method.version && time(q.qualified_utc) <= time(utc) && time(utc) <= time(q.valid_until_utc));

  return {
    specification, method, sop, runs, tests, composites, equipment, batches,
    isOutside, runOf, lotOf, volumeOf, tabletWeight, areaRatio, initialRatio, assay, resultOf,
    retestsOf, allowedRetests, withoutEvent, measuredAgain, isCauseShown, isSuitable, isQualified,
  };
}

/** Every use of a piece of equipment: which, when, and in which run, test or investigation. */
const usesOf = (records) => [
  ...records.hplc_runs.flatMap(({ run_id: id, instrument_id: instrument, ended_utc: ended, standard }) => [
    [instrument, ended, id], [standard.balance_id, standard.prepared_utc, id], [standard.pipette_id, standard.prepared_utc, id],
  ]),
  ...records.lims_tests.flatMap((t) => [[t.balance_id, t.prepared_utc, t.test_id], [t.pipette_id, t.prepared_utc, t.test_id]]),
  ...records.composites.map((c) => [c.balance_id, c.prepared_utc, c.composite_id]),
  ...records.investigations.map((i) => [i.retained_solution_check.instrument_id, i.retained_solution_check.performed_utc, i.investigation_id]),
];

function review(records) {
  const lab = laboratory(records);
  const found = [];
  const report = (code, ...ids) => found.push({ code, record_ids: ids });

  const counting = new Set(records.batch_results.flatMap((result) => result.test_ids));
  for (const test of records.lims_tests.filter((t) => counting.has(t.test_id))) {
    const { standard_potency_pct: potency, aliquot_volume_ml: aliquot, mean_tablet_weight_mg: weight } = test.calculation;
    const inputsAgree = potency === lab.lotOf(lab.runOf(test)).potency_as_is_pct && aliquot === lab.volumeOf(test.pipette_id)
      && weight === halfUp(lab.tabletWeight(test), 2);
    if (!inputsAgree) report("CALCULATION_INPUT_MISMATCH", test.test_id);
  }
  for (const { result_id: id, test_ids: testIds, reported_values_pct: values } of records.batch_results) {
    const isMean = values.length < testIds.length;
    if (isMean && testIds.some((testId) => lab.isOutside(lab.tests.get(testId).reported_result_pct))) report("OOS_RESULT_HIDDEN_IN_MEAN", id);
  }

  for (const investigation of records.investigations) {
    const { investigation_id: id, initial_test_id: initialId } = investigation;
    if (!lab.isCauseShown(investigation)) report("LABORATORY_CAUSE_NOT_SUPPORTED", id);
    const retests = lab.retestsOf(investigation);
    const beyond = retests.slice(lab.allowedRetests(investigation));
    if (beyond.length > 0) report("RETEST_LIMIT_EXCEEDED", id, ...beyond.map((test) => test.test_id));
    for (const { test_id: testId, analyst_id: analyst, prepared_utc: utc } of retests) {
      const isEligible = analyst !== lab.tests.get(initialId).analyst_id && lab.isQualified(analyst, utc);
      if (!isEligible) report("RETEST_ANALYST_NOT_ELIGIBLE", testId, analyst);
    }
  }

  for (const run of records.hplc_runs) {
    if (!lab.isSuitable(run)) report("SYSTEM_SUITABILITY_NOT_MET", run.run_id);
    const lot = lab.lotOf(run);
    const weighed = time(run.standard.prepared_utc);
    if (weighed < time(lot.qualified_utc) || weighed > time(lot.expires_utc)) report("REFERENCE_STANDARD_OUT_OF_DATE", run.run_id, lot.reference_standard_id);
  }
  for (const [id, utc, usedFor] of usesOf(records)) {
    const { calibrated_utc: calibrated, calibration_due_utc: due } = lab.equipment.get(id);
    if (time(utc) < time(calibrated) || time(utc) > time(due)) report("EQUIPMENT_OUT_OF_CALIBRATION", id, usedFor);
  }
  return found;
}

const underReview = (records) => records.investigations.find((investigation) => investigation.batch_record_id === BATCH);
const plannedRetests = (records) => {
  const lab = laboratory(records);
  return lab.retestsOf(underReview(records)).slice(0, lab.allowedRetests(underReview(records)));
};

/** Rules R2, R5, R6 and R8 of SOP-QC-014 for the batch under review. */
function decide(records) {
  const lab = laboratory(records);
  const isCauseShown = lab.isCauseShown(underReview(records));
  const isConfirmed = plannedRetests(records).some((test) => lab.isOutside(lab.resultOf(test)));
  const unconfirmed = isCauseShown ? "RELEASE_AFTER_CORRECTED_REPORT" : "HOLD_OOS_NEITHER_CONFIRMED_NOR_EXPLAINED";
  const unexplained = lab.isOutside(lab.resultOf(lab.tests.get(underReview(records).initial_test_id))) ? "NO_CAUSE_NOT_SHOWN" : "YES_CALCULATION_ERROR_CAUSED_IT";
  return {
    invalidation: isCauseShown ? "YES_INSTRUMENT_CAUSE_SHOWN" : unexplained,
    nextStep: isCauseShown && !isConfirmed ? "CLOSE_AS_LABORATORY_ERROR" : "FULL_SCALE_INVESTIGATION",
    disposition: isConfirmed ? "REJECT_OOS_CONFIRMED" : unconfirmed,
  };
}

const solve = ({ records }) => {
  const lab = laboratory(records);
  const { invalidation, nextStep, disposition } = decide(records);
  const lots = (batch) => batch.drug_substance_used.map((used) => used.lot_id);
  const own = lots(lab.batches.get(BATCH));
  const reached = records.batch_records.filter((batch) => batch.record_id !== BATCH && lots(batch).some((lot) => own.includes(lot)));
  return {
    findings: review(records),
    answers: {
      Q1: lab.resultOf(lab.tests.get(underReview(records).initial_test_id)),
      Q2: invalidation,
      Q3: nextStep,
      Q4: disposition,
      Q5: reached.map((batch) => batch.record_id),
    },
  };
};

const inOrder = (steps, message) => assert.deepEqual(steps, [...steps].sort((a, b) => time(a) - time(b)), message);

prove("13-assay-oos-investigation", solve, {
  "each reported result follows from its worksheet, and each mean from its tests": ({ records }) => {
    const lab = laboratory(records);
    for (const test of records.lims_tests) {
      const { standard_potency_pct: potency, aliquot_volume_ml: aliquot, mean_tablet_weight_mg: weight } = test.calculation;
      assert.equal(halfUp(lab.assay(test, { potency, aliquot }), 1), test.reported_result_pct, test.test_id);
      assert.equal(halfUp(lab.tabletWeight(test), 2), weight, test.test_id);
      assert.equal(lab.volumeOf(lab.runOf(test).standard.pipette_id), 5);
    }
    for (const { result_id: id, test_ids: testIds, reported_values_pct: values } of records.batch_results) {
      const each = testIds.map((testId) => lab.tests.get(testId).reported_result_pct);
      assert.deepEqual(values, values.length === each.length ? each : [halfUp(mean(each), 1)], id);
    }
  },

  "a shortcut gives another initial result": ({ records }, { answers }) => {
    const lab = laboratory(records);
    const test = lab.tests.get(underReview(records).initial_test_id);
    const run = lab.runOf(test);
    const opening = mean(run.standard_peak_areas);
    const [first, second] = test.sample_peak_areas.map((area) => ({ ratio: div(frac(area), opening) }));
    const closingIncluded = { ratio: div(mean(test.sample_peak_areas), mean([...run.standard_peak_areas, run.closing_standard_peak_area])) };
    const otherLots = records.reference_standards.filter((lot) => lot !== lab.lotOf(run)).map((lot) => ({ potency: lot.potency_as_is_pct }));
    for (const shortcut of [...otherLots, { potency: 100 }, { weight: frac(200) }, first, second, closingIncluded]) {
      assert.notEqual(halfUp(lab.assay(test, shortcut), 1), answers.Q1);
    }
  },

  "no doubt is left about either cause": ({ records }) => {
    const lab = laboratory(records);
    for (const investigation of records.investigations) {
      const { investigation_id: id, retained_solution_check: check, laboratory_conclusion: { cause } } = investigation;
      const test = lab.tests.get(investigation.initial_test_id);
      const run = lab.runOf(test);
      assert.equal(halfUp(lab.areaRatio(check), 4), check.sample_to_standard_area_ratio, id);
      assert.equal(halfUp(lab.initialRatio(test), 4), check.initial_run_area_ratio, id);
      assert.ok(time(check.performed_utc) - time(run.standard.prepared_utc) <= lab.method.solution_stability_hours * HOUR, id);
      assert.ok(lab.isSuitable(check), id);
      const quoted = /([\d.]+)% below the mean of the opening standards/.exec(cause);
      if (quoted) assert.equal(halfUp(percentBelow(mean(run.standard_peak_areas), frac(run.closing_standard_peak_area)), 1), Number(quoted[1]));

      // The size of the event and the retained solutions say the same, whichever potency is used.
      const potencies = [undefined, test.calculation.standard_potency_pct];
      const again = potencies.map((potency) => halfUp(lab.assay(test, { potency, ratio: lab.areaRatio(check) }), 1));
      assert.deepEqual([...again, lab.withoutEvent(investigation)].map(lab.isOutside), Array(3).fill(!lab.isCauseShown(investigation)), id);
      if (lab.isCauseShown(investigation)) assert.ok(Math.abs(lab.withoutEvent(investigation) - lab.measuredAgain(investigation)) <= 0.2, id);
    }
  },

  "no retest result is near enough to the limit to depend on rounding": ({ records }) => {
    const lab = laboratory(records);
    const planned = plannedRetests(records);
    assert.equal(planned.length, 3);
    for (const test of planned) assert.ok(Math.abs(lab.resultOf(test) - lab.specification.assay.lower_limit) >= 0.2, test.test_id);
    // While a planned retest fails, only more testing lifts the mean of all results to the limit, and testing stops there.
    if (!planned.some((test) => lab.isOutside(lab.resultOf(test)))) return;
    const { initial_test_id: id } = underReview(records);
    const results = [lab.tests.get(id), ...lab.retestsOf(underReview(records))].map((test) => test.reported_result_pct);
    const firstPass = results.findIndex((_, last) => !less(mean(results.slice(0, last + 1)), frac(lab.specification.assay.lower_limit)));
    assert.equal(firstPass, results.length - 1);
  },

  "the closed investigation was handled as the procedure requires": ({ records }) => {
    const lab = laboratory(records);
    const [closed, ...others] = records.investigations.filter((investigation) => investigation.batch_record_id !== BATCH);
    assert.deepEqual(others, []);
    const retests = lab.retestsOf(closed);
    assert.equal(retests.length, lab.allowedRetests(closed));
    assert.ok(retests.every((test) => !lab.isOutside(lab.resultOf(test))));
    assert.ok(records.batch_results.every((result) => !result.test_ids.includes(closed.initial_test_id)));
    inOrder([
      closed.opened_utc, closed.retained_solution_check.performed_utc, closed.laboratory_conclusion.submitted_utc, closed.qa_decision.decided_utc,
      closed.retest_plan.approved_utc, retests[0].prepared_utc, closed.qa_decision.closed_utc, lab.batches.get(closed.batch_record_id).status_changed_utc,
    ]);
    // In the open investigation QA has still to decide, and approved nothing beyond the plan.
    assert.equal(underReview(records).qa_decision, null);
    assert.deepEqual(underReview(records).retest_plan.amendments, []);
  },

  "nothing else in the records is out of order": ({ records }) => {
    const lab = laboratory(records);
    const between = (x, low, high) => assert.ok(x >= low && x <= high, String(x));
    for (const run of records.hplc_runs) {
      between(run.standard.weight_mg, 24, 26);
      const injections = 6 + 2 * records.lims_tests.filter((test) => test.run_id === run.run_id).length;
      assert.equal(time(run.ended_utc) - time(run.started_utc), (injections * lab.method.minutes_per_injection * HOUR) / 60, "no unexplained injections");
      const lot = lab.lotOf(run);
      if (lot.destroyed_utc !== null) assert.ok(time(run.standard.prepared_utc) < time(lot.destroyed_utc), run.run_id);
    }
    for (const lot of records.reference_standards) assert.equal(lot.remaining_mg === 0, lot.destroyed_utc !== null, lot.reference_standard_id);
    for (const test of records.lims_tests) {
      const run = lab.runOf(test);
      const composite = lab.composites.get(test.composite_id);
      between(test.composite_weight_mg, 190, 210);
      assert.equal(run.analyst_id, test.analyst_id);
      assert.equal(composite.batch_record_id, test.batch_record_id);
      assert.notEqual(test.reviewed_by, test.analyst_id);
      inOrder([
        lab.batches.get(test.batch_record_id).compression_completed_utc, composite.sampled_utc, composite.received_utc, composite.prepared_utc,
        run.standard.prepared_utc, test.prepared_utc, run.started_utc, run.ended_utc, test.reported_utc, test.reviewed_utc,
      ], test.test_id);
      assert.ok(time(run.ended_utc) - time(run.standard.prepared_utc) <= lab.method.solution_stability_hours * HOUR);
      assert.ok(time(test.prepared_utc) - time(composite.prepared_utc) <= 30 * 24 * HOUR);
    }
    for (const investigation of records.investigations) {
      for (const test of lab.retestsOf(investigation)) assert.ok(time(test.prepared_utc) > time(investigation.retest_plan.approved_utc));
    }
    for (const lot of records.drug_substance_lots) {
      const used = records.batch_records.flatMap((batch) => batch.drug_substance_used.map((d) => ({ ...d, batch }))).filter((d) => d.lot_id === lot.lot_id);
      assert.ok(used.reduce((kg, d) => kg + d.quantity_kg, 0) <= lot.received_kg, lot.lot_id);
      for (const { batch } of used) assert.ok(time(lot.released_utc) < time(batch.compression_completed_utc), batch.record_id);
    }
    for (const batch of records.batch_records) {
      const claim = batch.product_code === lab.specification.product_code ? lab.specification.label_claim_mg : 25;
      assert.equal(batch.drug_substance_used.reduce((kg, d) => kg + d.quantity_kg, 0), (batch.batch_size_tablets * claim) / 1_000_000, batch.record_id);
    }
  },
});
