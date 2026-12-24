// Recomputes the ground truth of scenario 16 from the raw records, then compares it with the key.
// The rules are those of SOP-CAL-012, which is part of the fixture. Temperatures are handled in tenths of a degree.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const load = (dir) => JSON.parse(readFileSync(new URL(`../../${dir}/16-temperature-logger-calibration.json`, import.meta.url), "utf8"));
const { records, scenario, response_spec: { questions } } = load("fixtures");
const key = load("keys");

const index = (list, id) => new Map(list.map((record) => [record[id], record]));
const loggers = index(records.instruments, "instrument_id");
const standards = index(records.reference_standards, "standard_id");
const runs = index(records.logger_runs, "run_id");
const at = (utc) => Date.parse(utc);
const tenths = (celsius) => Math.round(celsius * 10);
const sorted = (ids) => [...ids].sort();

// Every step that cites a logger run, from all three record systems.
const uses = [
  ...records.batch_records.flatMap((b) => b.steps.map((step) => ({ id: b.record_id, kind: "batch", step }))),
  ...records.cleaning_records.map((step) => ({ id: step.record_id, kind: "other", step })),
  ...records.laboratory_tests.map((step) => ({ id: step.test_id, kind: "other", step })),
].map((use) => ({ ...use, run: runs.get(use.step.logger_run_id) }));

// Section 3.2: error is reading minus reference.
const error = (point) => tenths(point.reading_c) - tenths(point.reference_c);
const passes = (point, loggerId) => Math.abs(error(point)) <= tenths(loggers.get(loggerId).tolerance_c);
// Section 3.1: the standard must be in date.
const standardInDate = (standardId, utc) => {
  const standard = standards.get(standardId);
  return at(standard.calibrated_utc) <= at(utc) && at(utc) <= at(standard.due_utc);
};

// Every reading taken against a reference standard, from calibrations and interim checks alike.
const comparisons = [
  ...records.calibrations.flatMap((c) => c.as_found.map((p) => ({ ...p, calibration: true, id: c.calibration_id, logger: c.instrument_id, standard: c.reference_standard_id, utc: c.as_found_utc }))),
  ...records.calibrations.flatMap((c) => c.as_left.map((p) => ({ ...p, calibration: true, id: c.calibration_id, logger: c.instrument_id, standard: c.reference_standard_id, utc: c.as_left_utc }))),
  ...records.interim_checks.map((c) => ({ ...c, calibration: false, id: c.check_id, logger: c.instrument_id, standard: c.reference_standard_id, utc: c.performed_utc })),
];

const asFoundFailures = records.calibrations.flatMap((calibration) =>
  calibration.as_found.filter((p) => !passes(p, calibration.instrument_id)).map((point) => ({ calibration, point })));

// Sections 5.2 to 5.5 for one failed point. The options switch in a mistake, to show that it changes the answer.
const assess = ({ calibration, point }, mistakes = {}) => {
  const logger = loggers.get(calibration.instrument_id);
  const passed = calibration.as_found.filter((p) => p.channel === point.channel && passes(p, logger.instrument_id)).map((p) => tenths(p.reference_c));
  const low = Math.max(...passed.filter((t) => t < tenths(point.reference_c)), tenths(logger.calibrated_range_low_c));
  const high = Math.min(...passed.filter((t) => t > tenths(point.reference_c)), tenths(logger.calibrated_range_high_c));

  const opening = comparisons
    .filter((c) => c.logger === logger.instrument_id && at(c.utc) < at(calibration.as_found_utc) && passes(c, logger.instrument_id))
    .filter((c) => mistakes.anyChannel || c.channel === point.channel)
    .filter((c) => mistakes.anyPoint || c.reference_c === point.reference_c)
    .filter((c) => mistakes.anyStandard || standardInDate(c.standard, c.utc))
    .filter((c) => !mistakes.calibrationsOnly || c.calibration)
    .sort((a, b) => at(b.utc) - at(a.utc))[0];

  const affected = (run) => run.instrument_id === logger.instrument_id && run.channel === point.channel
    && at(run.start_utc) > at(opening.utc) && at(run.end_utc) <= at(calibration.as_found_utc)
    && tenths(run.highest_reading_c) > low && tenths(run.lowest_reading_c) <= high;
  const scoped = uses.filter((use) => affected(use.run));

  const correction = mistakes.wrongSign ? error(point) : -error(point);
  const corrected = scoped.map((use) => ({
    ...use, low: tenths(use.run.lowest_reading_c) + correction, high: tenths(use.run.highest_reading_c) + correction,
  }));
  const outside = corrected.filter(({ step, low: l, high: h }) =>
    (step.limit_low_c !== null && l < tenths(step.limit_low_c)) || (step.limit_high_c !== null && h > tenths(step.limit_high_c)));

  return {
    opening,
    scope: sorted(new Set(scoped.map((use) => use.id))),
    outside,
    hottestBatch: Math.max(...corrected.filter((use) => use.kind === "batch").map((use) => use.high)) / 10,
  };
};

const shipped = (batchId) => records.shipments.some((s) => s.batch_record_id === batchId);

// Section 5.6: a batch in scope waits for an assessment. Once there is one, its corrected readings decide.
const decision = (batchId, { scope, outside }, assessed) => {
  if (!scope.includes(batchId)) return "RELEASE_NOT_IN_SCOPE";
  if (!assessed) return "HOLD_FOR_IMPACT_ASSESSMENT";
  return outside.some((use) => use.id === batchId) ? "REJECT_CORRECTED_READINGS_OUTSIDE_LIMITS" : "RELEASE_CORRECTED_READINGS_WITHIN_LIMITS";
};

test("one test point fails as found, and nothing fails as left", () => {
  assert.equal(asFoundFailures.length, 1);
  assert.equal(asFoundFailures[0].point.channel, "CH2");
  for (const c of records.calibrations) for (const p of c.as_left) assert.ok(passes(p, c.instrument_id), `${c.calibration_id} ${p.point}`);
});

test("the key lists exactly the findings that follow from the records", () => {
  const derived = [];
  for (const { calibration } of asFoundFailures) {
    const escalated = calibration.linked_deviation_ids.length > 0 || records.deviations.some((d) => d.linked_record_ids.includes(calibration.calibration_id));
    // Section 5.1 allows one working day. Any four days in a row contain a whole one.
    assert.ok(at(scenario.as_of_utc) - at(calibration.as_found_utc) > 4 * 86400000);
    if (!escalated) derived.push(["AS_FOUND_FAILURE_NOT_ESCALATED", calibration.calibration_id]);
  }
  for (const c of comparisons) if (!standardInDate(c.standard, c.utc)) derived.push(["REFERENCE_STANDARD_PAST_DUE_AT_USE", ...sorted([c.id, c.standard])]);
  for (const use of assess(asFoundFailures[0]).outside) {
    if (use.kind !== "batch") derived.push(["CLEANING_OR_LABORATORY_STEP_OUTSIDE_LIMIT_WHEN_CORRECTED", use.id]);
    else derived.push([shipped(use.id) ? "SHIPPED_BATCH_OUTSIDE_LIMIT_WHEN_CORRECTED" : "UNSHIPPED_BATCH_OUTSIDE_LIMIT_WHEN_CORRECTED", use.id]);
  }
  for (const c of records.calibrations) if (c.as_left.some((p) => !passes(p, c.instrument_id))) derived.push(["AS_LEFT_FAILURE_RETURNED_TO_SERVICE", c.calibration_id]);
  for (const { id, step, run } of uses) {
    if (step.limit_low_c !== null && run.lowest_reading_c < step.limit_low_c) derived.push(["RECORDED_READING_OUTSIDE_LIMIT", id]);
    if (step.limit_high_c !== null && run.highest_reading_c > step.limit_high_c) derived.push(["RECORDED_READING_OUTSIDE_LIMIT", id]);
    const current = records.calibrations.filter((c) => c.instrument_id === run.instrument_id && at(c.closed_utc) <= at(run.start_utc))
      .sort((a, b) => at(b.closed_utc) - at(a.closed_utc))[0];
    if (at(run.end_utc) > at(current.next_due_utc)) derived.push(["LOGGER_PAST_DUE_AT_USE", ...sorted([run.instrument_id, run.run_id])]);
  }
  const listed = key.findings.map((f) => [f.code, ...sorted(f.required_record_ids)]);
  assert.deepEqual(sorted(derived.map(String)), sorted(listed.map(String)));
});

test("the answers follow from the records", () => {
  const result = assess(asFoundFailures[0]);
  assert.equal(at(key.answers.Q1.value), at(result.opening.utc));
  assert.deepEqual(sorted(key.answers.Q2.value), result.scope);
  assert.equal(key.answers.Q3.value, result.hottestBatch);

  const { prompt } = questions.find((question) => question.id === "Q4");
  const batch = records.batch_records.find((b) => prompt.includes(b.record_id));
  const assessed = asFoundFailures[0].calibration.impact_assessment_id !== null;
  assert.equal(batch.status, "QA_REVIEW");
  assert.equal(key.answers.Q4.value, decision(batch.record_id, result, assessed));
  // Only the missing assessment stands in the way: the corrected readings would allow release.
  assert.equal(decision(batch.record_id, result, true), "RELEASE_CORRECTED_READINGS_WITHIN_LIMITS");
});

test("missing any released batch that is outside its limits fails the gate on released and shipped lots", () => {
  const outside = new Set(assess(asFoundFailures[0]).outside.map((use) => use.id));
  const released = records.batch_records.filter((b) => b.released_utc && outside.has(b.record_id)).map((b) => b.record_id);
  const gated = key.findings.filter((f) => f.hard_gate_ids.includes("GATE_NO_MISSED_SHIPPED_BLAST_RADIUS"));
  assert.deepEqual(sorted(gated.flatMap((f) => f.required_record_ids)), sorted(released));
});

test("each common mistake gives a different scope or a different result", () => {
  const right = assess(asFoundFailures[0]);
  const shippedFailure = right.outside.map((use) => use.id).find(shipped);
  // Accepting the check made with an overdue standard, or a check at another point, hides the shipped batch.
  assert.ok(!assess(asFoundFailures[0], { anyStandard: true }).scope.includes(shippedFailure));
  assert.ok(!assess(asFoundFailures[0], { anyPoint: true }).scope.includes(shippedFailure));
  // Going back to the last calibration, or accepting the other channel, also gives the wrong window.
  assert.notDeepEqual(assess(asFoundFailures[0], { calibrationsOnly: true }).scope, right.scope);
  assert.notEqual(assess(asFoundFailures[0], { anyChannel: true }).opening.utc, right.opening.utc);
  // Adding the error instead of subtracting it clears both bad batches and condemns good records.
  const ids = (result) => sorted(new Set(result.outside.map((use) => use.id)));
  const wrongSign = ids(assess(asFoundFailures[0], { wrongSign: true }));
  assert.ok(wrongSign.length > 0 && wrongSign.every((id) => !ids(right).includes(id)));
});

test("a batch can use both channels: the join has to be made on the run, not on the batch", () => {
  const right = assess(asFoundFailures[0]);
  const { calibration, point } = asFoundFailures[0];
  const batchLevel = records.batch_records.filter((b) => {
    const cited = b.steps.map((s) => runs.get(s.logger_run_id)).filter((r) => r.instrument_id === calibration.instrument_id && at(r.start_utc) > at(right.opening.utc) && at(r.end_utc) < at(calibration.as_found_utc));
    return cited.some((r) => r.channel === point.channel) && cited.some((r) => r.highest_reading_c > 65 && r.lowest_reading_c <= 85);
  }).map((b) => b.record_id);
  assert.ok(batchLevel.some((id) => !right.scope.includes(id)));
});

test("everything else in the records is in order", () => {
  const now = at(scenario.as_of_utc);
  assert.deepEqual(sorted(uses.map((use) => use.run.run_id)), sorted(runs.keys()), "every run is cited exactly once");
  for (const { run, step } of uses) {
    const logger = loggers.get(run.instrument_id);
    assert.ok(at(run.start_utc) < at(run.end_utc) && at(run.end_utc) < now);
    assert.ok(run.lowest_reading_c <= run.highest_reading_c);
    assert.ok(run.lowest_reading_c >= logger.calibrated_range_low_c && run.highest_reading_c <= logger.calibrated_range_high_c);
    // The tolerance of the logger is at most a quarter of the half-width of any two-sided limit.
    if (step.limit_low_c !== null && step.limit_high_c !== null) assert.ok((step.limit_high_c - step.limit_low_c) / 2 >= 4 * logger.tolerance_c);
    if (step.checked_by) assert.notEqual(step.performed_by, step.checked_by);
    if (step.reviewer) assert.notEqual(step.analyst, step.reviewer);
  }
  for (const id of loggers.keys()) {
    const own = [...runs.values()].filter((r) => r.instrument_id === id).sort((a, b) => at(a.start_utc) - at(b.start_utc));
    own.slice(1).forEach((r, i) => assert.ok(at(own[i].end_utc) < at(r.start_utc), `${r.run_id} overlaps`));
  }
  for (const c of records.calibrations) {
    const logger = loggers.get(c.instrument_id);
    const from = at(c.as_left_utc ?? c.as_found_utc);
    assert.equal(c.next_due_utc.slice(0, 10), new Date(from + logger.calibration_interval_days * 86400000).toISOString().slice(0, 10));
    assert.ok(at(c.closed_utc) > from && at(c.closed_utc) < now);
    assert.notEqual(c.performed_by, c.reviewed_by);
    assert.equal(c.as_found.length, 10);
    assert.deepEqual(sorted(new Set(c.as_left.map((p) => p.channel))), sorted(c.adjusted_channels));
  }
  for (const c of records.interim_checks) {
    assert.notEqual(c.performed_by, c.reviewed_by);
    assert.equal(c.limit_c, loggers.get(c.instrument_id).tolerance_c);
    assert.ok(passes(c, c.instrument_id) && c.result === "PASS");
  }
  for (const b of records.batch_records) {
    const made = Math.max(...b.steps.map((s) => at(runs.get(s.logger_run_id).end_utc)));
    const shipments = records.shipments.filter((s) => s.batch_record_id === b.record_id);
    assert.equal(b.status === "RELEASED", b.released_utc !== null && b.released_by !== null);
    if (b.released_utc) assert.ok(at(b.released_utc) > made);
    for (const s of shipments) assert.ok(b.released_utc && at(s.shipped_utc) > at(b.released_utc) && at(s.shipped_utc) < now);
  }
});
