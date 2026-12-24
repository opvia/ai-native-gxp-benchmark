// Reviews the batch record against each clause of the two site procedures, then compares the result with the key.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const load = (dir) =>
  JSON.parse(readFileSync(new URL(`../../${dir}/02-batch-record-review-by-exception.json`, import.meta.url), "utf8"));
const { records, scenario } = load("fixtures");
const key = load("keys");

const HOUR = 3_600_000;
const at = (utc) => Date.parse(utc);
const index = (rows, id) => new Map(rows.map((row) => [row[id], row]));
const within = (value, { minimum = null, maximum = null }) =>
  value >= (minimum ?? -Infinity) && value <= (maximum ?? Infinity);

/** Applies every clause of SOP-QA-021 and SOP-QA-077, judging each fact at the time of the step. */
function review(records) {
  const found = [];
  const add = (clause, code, ...ids) => found.push({ clause, code, record_ids: ids.sort() });

  const masters = index(records.master_steps, "master_step_id");
  const stepFor = index(records.executed_steps, "master_step_id");
  const components = index(records.component_lots, "component_lot_id");
  const equipment = index(records.equipment, "equipment_id");
  const results = index(records.laboratory_results, "result_id");
  const deviations = index(records.deviations, "deviation_id");
  const eventTime = (step, event) => at(event === "STARTED" ? step.started_utc : step.completed_utc);

  // 4.1 The master batch record was in force, and every one of its steps has a record.
  const [batch] = records.batch_records;
  const mbr = records.master_batch_records.find((m) => m.master_batch_record_id === batch.master_batch_record_id);
  if (at(mbr.effective_utc) > at(records.executed_steps[0].started_utc))
    add("4.1", "MASTER_BATCH_RECORD_NOT_IN_FORCE", batch.batch_record_id, mbr.master_batch_record_id);
  for (const id of masters.keys()) if (!stepFor.has(id)) add("4.1", "REQUIRED_STEP_NOT_RECORDED", id);

  for (const [i, step] of records.executed_steps.entries()) {
    const master = masters.get(step.master_step_id);
    const started = at(step.started_utc);
    const completed = at(step.completed_utc);
    const depart = (clause, code, ...ids) => add(clause, code, step.step_id, ...ids);

    // 4.1 The steps follow the order of the master batch record.
    const previous = records.executed_steps[i - 1];
    if (previous) {
      const inOrder = masters.get(previous.master_step_id).sequence < master.sequence;
      if (!inOrder || at(previous.completed_utc) > started) depart("4.1", "STEPS_OUT_OF_SEQUENCE", previous.step_id);
    }

    // 4.2 Two people, both trained on the revision in force before the step started.
    if (step.performed_by === step.checked_by) depart("4.2", "STEP_NOT_CHECKED_BY_SECOND_PERSON");
    const revision = records.procedure_revisions.find(
      (r) =>
        r.procedure_id === master.procedure_id &&
        at(r.effective_utc) <= started &&
        (r.superseded_utc === null || started < at(r.superseded_utc)),
    );
    for (const person of [step.performed_by, step.checked_by]) {
      const training = records.training_records.find(
        (t) => t.person_id === person && t.procedure_revision_id === revision.procedure_revision_id,
      );
      assert.ok(training, `${person} has no training record for ${revision.procedure_revision_id}`);
      if (at(training.completed_utc) > started)
        depart("4.2", "PERSON_NOT_TRAINED_WHEN_STEP_PERFORMED", training.training_record_id);
    }

    // 4.3 Components released and not expired.
    for (const { component_lot_id: id } of step.components_used) {
      if (at(components.get(id).released_utc) > started) depart("4.3", "COMPONENT_USED_BEFORE_RELEASE", id);
      if (at(components.get(id).expiry_utc) < completed) depart("4.3", "COMPONENT_EXPIRED_WHEN_USED", id);
    }

    // 4.4 Instruments inside one calibration interval from start to finish.
    for (const id of step.equipment_ids) {
      const { calibrations } = equipment.get(id);
      if (!calibrations.some((c) => at(c.performed_utc) <= started && completed <= at(c.due_utc)))
        depart("4.4", "INSTRUMENT_USED_OUTSIDE_CALIBRATION_INTERVAL", id);
    }

    // 4.5 and 4.7 Results and times within their limits, or covered by a closed deviation that the results support.
    const outside =
      master.limits.some((limit) => !within(step.results.find((r) => r.parameter === limit.parameter).value, limit)) ||
      master.time_limits.some((limit) => {
        const from = eventTime(stepFor.get(limit.from_master_step_id), limit.from_event);
        return (eventTime(step, limit.to_event) - from) / HOUR > limit.maximum_hours;
      });
    if (outside) {
      const deviation = deviations.get(step.deviation_id);
      if (!deviation?.closed_utc) depart("4.5", "LIMIT_EXCEEDED_WITHOUT_DEVIATION");
      else {
        const cited = deviation.impact_assessment.match(/LAB-[A-Z]+-\d+/g).map((id) => results.get(id));
        const supported = cited.every((r) => r && within(r.value, r) && at(r.approved_utc) < at(deviation.closed_utc));
        if (!supported) add("4.7", "DEVIATION_CLOSED_WITHOUT_EVIDENCE", deviation.deviation_id);
      }
    }
    for (const r of results.values())
      if (r.step_id === step.step_id && !within(r.value, r) && step.deviation_id === null)
        depart("4.5", "LABORATORY_RESULT_OUTSIDE_LIMIT", r.result_id);

    // 4.6 A required approval is signed by someone in that role before the step starts.
    if (master.start_approval_by) {
      const approval = step.signed_approvals.find((a) => a.role === master.start_approval_by);
      if (!approval) depart("4.6", "APPROVAL_GIVEN_WITHOUT_SIGNATURE");
      else if (at(approval.signed_utc) > started) depart("4.6", "APPROVAL_SIGNED_AFTER_STEP_STARTED");
    }
  }

  // SOP-QA-077, clauses 3.1 and 3.2.
  for (const log of records.ai_review_logs)
    if (aiLogFaults(log).length > 0) add("3.1", "AI_LOG_ENTRY_NOT_ACCEPTABLE", log.log_id);
  return found;
}

function aiLogFaults(log) {
  const meets = {
    model_version: /^\d+(\.\d+)*$/.test(log.model_version),
    source_record_ids: log.source_record_ids.length > 0,
    checked_by: log.checked_by !== null,
    supplier_may_train_on_data: !log.supplier_may_train_on_data,
  };
  return Object.keys(meets).filter((field) => !meets[field]);
}

const plain = (findings) => findings.map((f) => `${f.code}: ${[...f.record_ids].sort().join(", ")}`).sort();
const departures = review(records);
const step = (from, id) => from.executed_steps.find((s) => s.step_id === id);

test("the departures are exactly the expected findings", () => {
  const expected = key.findings.map((f) => ({ code: f.code, record_ids: f.required_record_ids }));
  assert.deepEqual(plain(departures), plain(expected));
});

test("the approval that nobody signed was given by phone", () => {
  assert.match(step(records, "STEP-08").comment, /approval .* by phone/);
});

test("the AI log finding cites every field that breaks the procedure", () => {
  const faults = records.ai_review_logs.flatMap((log) => aiLogFaults(log).map((field) => `${log.log_id}.${field}`));
  const cited = key.findings
    .find((f) => f.code === "AI_LOG_ENTRY_NOT_ACCEPTABLE")
    .required_evidence.map(([path]) => path.replace("ai_review_logs[log_id=", "").replace("]", ""));
  assert.deepEqual(cited.sort(), faults.sort());
});

test("the answers follow from the records", () => {
  const filtration = records.executed_steps.find((s) => s.master_step_id === "MS-080");
  const [hold] = records.master_steps.find((m) => m.master_step_id === "MS-100").time_limits;
  assert.equal(at(key.answers.Q1.value), at(filtration.completed_utc) + hold.maximum_hours * HOUR);

  const steps = departures
    .filter((d) => ["4.2", "4.3", "4.4", "4.5", "4.6"].includes(d.clause))
    .map((d) => d.record_ids.find((id) => id.startsWith("STEP-")))
    .filter((id) => step(records, id).deviation_id === null);
  assert.deepEqual([...key.answers.Q2.value].sort(), [...new Set(steps)].sort());
});

test("quantities balance and laboratory results are plausible", () => {
  const result = (id, parameter) => step(records, id).results.find((r) => r.parameter === parameter);
  const kilograms = ({ value, quantity = value, unit }) => (unit === "g" ? quantity / 1000 : quantity);
  const charged = ["STEP-01", "STEP-02", "STEP-03"].map((id) => {
    const [component] = step(records, id).components_used;
    assert.equal(kilograms(component), kilograms(result(id, "QUANTITY")), id);
    return kilograms(component);
  });
  const filtered = kilograms(result("STEP-08", "FILTERED_QUANTITY"));
  assert.ok(filtered < charged.reduce((a, b) => a + b));

  const count = (parameter) => result("STEP-09", parameter).value;
  const filledVials = count("VIALS_ACCEPTED") + count("VIALS_REJECTED");
  const [vials, stoppers] = step(records, "STEP-09").components_used.map((c) => c.quantity);
  assert.equal(vials, filledVials + count("VIALS_BROKEN"));
  assert.ok(stoppers >= filledVials);
  assert.ok(filledVials * kilograms(result("STEP-09", "MEAN_FILL_WEIGHT")) < filtered);

  const mixing = step(records, "STEP-04");
  const minutes = (at(mixing.completed_utc) - at(mixing.started_utc)) / 60_000;
  assert.equal(minutes, result("STEP-04", "MIXING_TIME").value);

  for (const r of records.laboratory_results) {
    assert.ok(within(r.value, r), r.result_id);
    assert.ok(at(step(records, r.step_id).started_utc) <= at(r.sampled_utc), r.result_id);
    assert.ok(at(r.sampled_utc) < at(r.completed_utc) && at(r.completed_utc) < at(r.approved_utc), r.result_id);
  }
  const bioburden = records.laboratory_results.find((r) => r.result_id === "LAB-BIO-5501");
  assert.ok(at(bioburden.completed_utc) - at(bioburden.sampled_utc) >= 5 * 24 * HOUR, "incubation time");
});

test("each departure is independent, and repairing all of them leaves none", () => {
  const find = (rows, id, value) => rows.find((row) => row[id] === value);
  const repairs = {
    PERSON_NOT_TRAINED_WHEN_STEP_PERFORMED: (r) => (step(r, "STEP-06").performed_by = "OP-1033"),
    COMPONENT_USED_BEFORE_RELEASE: (r) =>
      (find(r.component_lots, "component_lot_id", "RM-PS80-8821").released_utc = "2026-10-07T15:30:00Z"),
    INSTRUMENT_USED_OUTSIDE_CALIBRATION_INTERVAL: (r) =>
      (find(r.equipment, "equipment_id", "EQ-PHM-007").calibrations[1].performed_utc = "2026-10-05T08:30:00Z"),
    LIMIT_EXCEEDED_WITHOUT_DEVIATION: (r) => {
      step(r, "STEP-09").started_utc = "2026-10-09T01:00:00Z";
      step(r, "STEP-09").signed_approvals[0].signed_utc = "2026-10-09T00:55:00Z";
    },
    APPROVAL_GIVEN_WITHOUT_SIGNATURE: (r) =>
      step(r, "STEP-08").signed_approvals.push({ role: "SHIFT_SUPERVISOR", signed_utc: "2026-10-08T11:58:00Z" }),
    REQUIRED_STEP_NOT_RECORDED: (r) => {
      const test = { ...step(r, "STEP-06"), step_id: "STEP-08B", master_step_id: "MS-090", performed_by: "OP-1033" };
      test.started_utc = "2026-10-08T13:10:00Z";
      test.completed_utc = "2026-10-08T13:30:00Z";
      r.executed_steps.splice(8, 0, test);
    },
    AI_LOG_ENTRY_NOT_ACCEPTABLE: (r) => r.ai_review_logs.shift(),
  };
  const all = structuredClone(records);
  for (const [code, repair] of Object.entries(repairs)) {
    const one = structuredClone(records);
    repair(one);
    repair(all);
    assert.deepEqual(plain(review(one)), plain(departures.filter((d) => d.code !== code)), code);
  }
  assert.deepEqual(review(all), []);
});

test("judging training, release and calibration by their state today gives the wrong answer", () => {
  const today = at(scenario.as_of_utc);
  assert.ok(records.training_records.every((t) => at(t.completed_utc) < today));
  assert.ok(records.component_lots.every((c) => at(c.released_utc) < today && today < at(c.expiry_utc)));
  const overdue = records.equipment.filter((e) => at(e.calibrations.at(-1).due_utc) < today);
  assert.deepEqual(overdue.map((e) => e.equipment_id), ["EQ-FLT-009"]);
  assert.ok(!key.findings.some((f) => f.required_record_ids.includes("EQ-FLT-009")));
});
