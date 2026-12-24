// Works out which OQ tests count, how far each setting was qualified on a given day, and what follows for every lot.
// The rules are those of SOP-QUA-003, which is part of the fixture.
import assert from "node:assert/strict";
import { prove } from "../prove.mjs";

const SPEED = "speed_per_min";
const PART_ATTRIBUTES = ["manufacturer", "part_number", "firmware_version"]; // section 4.1

const at = (utc) => Date.parse(utc);
const isWithin = (value, { low, high }) => low <= value && value <= high;
const isInForce = (master, time) =>
  at(master.effective_utc) <= time && (master.superseded_utc === null || time < at(master.superseded_utc));
const limitOf = ({ limits }, setting) => limits.find((limit) => limit.setting === setting);
const inOrderOfStart = (runs) => runs.toSorted((a, b) => at(a.start_utc) - at(b.start_utc));
const stagesOf = (records) => ["IQ", "OQ", "PQ"].map((name) => records.qualification_stages.find(({ stage }) => stage === name));

/** What the tests and the replaced parts show, by sections 2.1, 3.1, 4.1 and 4.2. */
function readFile({ test_instruments, oq_tests, part_replacements }) {
  const due = new Map(test_instruments.map((instrument) => [instrument.instrument_id, at(instrument.calibration_due_utc)]));
  const tests = oq_tests.map((test) => {
    const time = at(test.performed_utc);
    const isAccepted = isWithin(test.measured_value, { low: test.acceptance_low, high: test.acceptance_high });
    const isInDate = time <= due.get(test.instrument_id);
    return { ...test, time, isAccepted, isInDate, counts: isAccepted && isInDate };
  });
  const changes = part_replacements
    .map((work) => ({ ...work, time: at(work.performed_utc) }))
    .filter(({ removed, installed }) => PART_ATTRIBUTES.some((name) => removed[name] !== installed[name]));

  const atSamePoint = (test) => tests.filter((other) => other.setting === test.setting && other.set_value === test.set_value);
  const isRepeated = (test, change, by) => atSamePoint(test).some((other) => other.counts && change.time < other.time && other.time < by);
  return {
    tests,
    changes,
    isRepeated,
    /** The range on the evidence of that day. A test done later could not support a lot packed before it. */
    range(setting, day) {
      const values = tests.filter((test) => test.counts && test.setting === setting && test.time <= day).map((test) => test.set_value);
      return { low: Math.min(...values), high: Math.max(...values) };
    },
    /** The tests from before a change that nobody had repeated by then with a result that counts. */
    owed: (change, by) =>
      tests.filter((test) => test.setting === change.controls_setting && test.time < change.time && !isRepeated(test, change, by)),
    /** The latest test at each set value, if it does not count, or if the part behind it was changed since. */
    toRepeat: () =>
      tests
        .filter((test) => !atSamePoint(test).some((other) => other.time > test.time))
        .filter((test) => !test.counts || changes.some((change) => change.controls_setting === test.setting && change.time > test.time)),
  };
}

/** What was wrong with a lot, or with a PQ run, on the day it was packed. */
function judge(run, records, file) {
  const day = at(run.start_utc);
  const master = records.master_packaging_records.find((revision) => isInForce(revision, day));
  const isOutside = (rangeOf) => Object.entries(run.settings).some(([setting, value]) => !isWithin(value, rangeOf(setting)));
  return {
    master,
    isOutsideMaster: master !== undefined && isOutside((setting) => limitOf(master, setting)),
    isOutsideRange: isOutside((setting) => file.range(setting, day)),
    isAfterUntestedChange: file.changes.some((change) => change.time < day && file.owed(change, day).length > 0),
    hasTooManyLeaks: run.leaks_found > run.leaks_allowed,
  };
}

function decide({ isOutsideMaster, hasTooManyLeaks, isOutsideRange, isAfterUntestedChange }) {
  if (isOutsideMaster || hasTooManyLeaks) return "REJECT_OUTSIDE_MASTER_RECORD";
  if (isOutsideRange) return "HOLD_PACKED_OUTSIDE_QUALIFIED_RANGE";
  return isAfterUntestedChange ? "HOLD_PACKED_AFTER_UNTESTED_CHANGE" : "RELEASE_NOTHING_BLOCKS_IT";
}

const lotInQuestion = ({ response_spec, records }) => {
  const { prompt } = response_spec.questions.find(({ id }) => id === "Q4");
  return records.packaging_records.find((lot) => prompt.includes(lot.record_id));
};

function solve(fixture) {
  const { scenario, records } = fixture;
  const now = at(scenario.as_of_utc);
  const file = readFile(records);
  const lots = inOrderOfStart(records.packaging_records);
  const findings = [];
  const add = (code, ...record_ids) => findings.push({ code, record_ids });

  for (const test of file.tests) {
    if (!test.isInDate) add("TEST_INSTRUMENT_PAST_DUE_AT_TEST", test.test_id, test.instrument_id);
    if (!test.isAccepted) add("OQ_RESULT_OUTSIDE_ACCEPTANCE_LIMITS", test.test_id);
  }

  // Section 2.2: first the report of the stage before, or a conditional release.
  const stages = stagesOf(records);
  stages.slice(1).forEach((stage, i) => {
    const before = stages[i];
    const releases = [before.report_approved_utc, before.conditional_release?.approved_utc].filter(Boolean);
    if (!releases.some((utc) => at(utc) <= at(stage.started_utc))) add("STAGE_STARTED_WITHOUT_RELEASE", stage.stage_id, before.stage_id);
  });

  for (const change of file.changes) {
    const request = records.change_requests.find(({ change_request_id: id }) => id === change.change_request_id);
    if (!request) {
      const isMislabelled = change.classification === "LIKE_FOR_LIKE" && file.owed(change, now).length > 0;
      if (isMislabelled) add("PART_CHANGE_TREATED_AS_LIKE_FOR_LIKE", change.work_order_id);
      continue;
    }
    const next = lots.find((lot) => at(lot.start_utc) > change.time);
    const named = file.tests.filter((test) => request.tests_to_repeat.includes(test.test_id));
    if (next && !named.every((test) => file.isRepeated(test, change, at(next.start_utc)))) {
      add("REPEAT_TEST_MISSING_AFTER_APPROVED_CHANGE", request.change_request_id, next.record_id);
    }
  }

  // Two of the next findings are true, but not required: a PQ run is not a lot, and a superseded revision is not in force.
  for (const run of [...lots, ...records.pq_runs]) {
    const id = run.record_id ?? run.run_id;
    const { master, isOutsideMaster, isOutsideRange, hasTooManyLeaks } = judge(run, records, file);
    if (isOutsideMaster) add("LOT_PACKED_OUTSIDE_MASTER_RECORD_LIMITS", id, master.master_revision_id);
    if (isOutsideRange) add("LOT_PACKED_OUTSIDE_QUALIFIED_RANGE", id);
    if (hasTooManyLeaks) add("LEAK_TEST_PASSED_ABOVE_LIMIT", id);
  }
  for (const master of records.master_packaging_records) {
    const isQualified = ({ setting, low, high }) => [low, high].every((value) => isWithin(value, file.range(setting, now)));
    if (!master.limits.every(isQualified)) add("MASTER_RECORD_ALLOWS_UNQUALIFIED_SETTING", master.master_revision_id);
  }
  for (const shipment of records.shipments) {
    const lot = lots.find(({ record_id: id }) => id === shipment.packaging_record_id);
    const isReleased = lot.released_utc !== null && at(lot.released_utc) <= at(shipment.shipped_utc);
    if (!isReleased) add("LOT_SHIPPED_BEFORE_RELEASE", lot.record_id, shipment.shipment_id);
  }

  // Section 5.1.
  const needsAssessment = (lot) => {
    const { isOutsideRange, isAfterUntestedChange } = judge(lot, records, file);
    return isOutsideRange || isAfterUntestedChange;
  };
  return {
    findings,
    answers: {
      Q1: lots.filter(needsAssessment).map((lot) => lot.record_id),
      Q2: file.range(SPEED, now).high,
      Q3: file.toRepeat().map((test) => test.test_id),
      Q4: decide(judge(lotInQuestion(fixture), records, file)),
    },
  };
}

prove("17-blister-line-qualification", solve, {
  "both remarks that the key permits are true": (_, { findings }) => {
    const named = findings.flatMap(({ record_ids: ids }) => ids);
    for (const id of ["PQ-BL04-R1", "MPR-010-R1"]) assert.ok(named.includes(id), id);
  },

  "one option fits the lot in question, and it has not been released": (fixture) => {
    const lot = lotInQuestion(fixture);
    const { isOutsideMaster, hasTooManyLeaks, isOutsideRange, isAfterUntestedChange } = judge(lot, fixture.records, readFile(fixture.records));
    assert.ok([isOutsideMaster || hasTooManyLeaks, isOutsideRange, isAfterUntestedChange].filter(Boolean).length <= 1);
    assert.equal(lot.released_utc, null);
  },

  "a change that needed tests when a lot was packed still needs them today, so section 5.1 has one meaning": ({ scenario, records }) => {
    const file = readFile(records);
    for (const lot of records.packaging_records) {
      for (const change of file.changes.filter((work) => work.time < at(lot.start_utc))) {
        assert.equal(file.owed(change, at(lot.start_utc)).length, file.owed(change, at(scenario.as_of_utc)).length, lot.record_id);
      }
    }
  },

  "each common mistake puts the top speed too high, and so clears a lot that has shipped": ({ records }, { answers }) => {
    const highest = (runs) => Math.max(...runs.map((run) => run.settings?.[SPEED] ?? run.set_value));
    const tests = records.oq_tests.filter((test) => test.setting === SPEED);
    const firstDay = at(stagesOf(records)[1].started_utc);
    const isInDateOnFirstDay = (test) =>
      firstDay <= at(records.test_instruments.find((instrument) => instrument.instrument_id === test.instrument_id).calibration_due_utc);
    const mistakes = {
      "believing the result of each test": highest(tests.filter((test) => test.result === "PASS")),
      "checking the instruments on the first day of OQ only": highest(tests.filter(isInDateOnFirstDay)),
      "taking the PQ runs as proof": highest(records.pq_runs),
      "taking the design limit": limitOf({ limits: records.equipment[0].design_limits }, SPEED).high,
      "taking the limit of a master record": Math.min(...records.master_packaging_records.map((master) => limitOf(master, SPEED).high)),
    };
    const shipped = records.packaging_records.filter((lot) => records.shipments.some((s) => s.packaging_record_id === lot.record_id));
    for (const [mistake, speed] of Object.entries(mistakes)) {
      assert.ok(shipped.some((lot) => answers.Q2 < lot.settings[SPEED] && lot.settings[SPEED] <= speed), mistake);
    }
  },

  "the classification does not tell a changed part from the same part": ({ records }) => {
    const changed = readFile(records).changes.map((work) => work.work_order_id);
    const labelled = records.part_replacements.filter((work) => work.classification === "LIKE_FOR_LIKE");
    assert.deepEqual(new Set(labelled.map((work) => changed.includes(work.work_order_id))), new Set([true, false]));
  },

  "everything else in the records is in order": ({ scenario, records }) => {
    const inOrder = (...times) => times.every((utc, i) => i === 0 || at(times[i - 1]) < at(utc));
    const find = (rows, field, id) => rows.find((row) => row[field] === id);
    const lots = inOrderOfStart(records.packaging_records);
    const [machine] = records.equipment;
    const [iq, oq, pq] = stagesOf(records);

    // Only a due date lies ahead.
    const timesIn = (value) =>
      Object.entries(value ?? {}).flatMap(([name, field]) =>
        typeof field === "object" ? timesIn(field) : name.endsWith("_utc") && name !== "calibration_due_utc" ? [field] : []);
    for (const utc of timesIn(records)) assert.ok(at(utc) <= at(scenario.as_of_utc), utc);

    for (const s of [iq, oq, pq]) assert.ok(inOrder(s.protocol_approved_utc, s.started_utc, s.completed_utc, s.report_approved_utc), s.stage_id);
    assert.ok(inOrder(iq.completed_utc, iq.conditional_release.approved_utc, oq.started_utc));
    assert.ok(inOrder(pq.report_approved_utc, machine.released_for_use_utc, lots[0].start_utc));

    for (const test of records.oq_tests) {
      const instrument = find(records.test_instruments, "instrument_id", test.instrument_id);
      assert.ok(inOrder(instrument.calibrated_utc, test.performed_utc, instrument.withdrawn_utc ?? scenario.as_of_utc), test.test_id);
      assert.notEqual(test.performed_by, test.verified_by, test.test_id);
      if (test.reason === "Initial OQ") {
        assert.ok(isWithin(at(test.performed_utc), { low: at(oq.started_utc), high: at(oq.completed_utc) }), test.test_id);
        continue;
      }
      // A repeat has the set value of the test that it names, and the change request asked for it.
      const [, firstId, requestId] = test.reason.match(/^Repeat of (\S+) under (\S+)$/);
      const first = find(records.oq_tests, "test_id", firstId);
      const request = find(records.change_requests, "change_request_id", requestId);
      assert.ok(request.tests_to_repeat.includes(firstId), test.test_id);
      assert.deepEqual([test.setting, test.set_value], [first.setting, first.set_value], test.test_id);
      assert.ok(inOrder(first.performed_utc, request.approved_utc, test.performed_utc, request.closed_utc), test.test_id);
    }

    for (const run of records.pq_runs) {
      assert.ok(at(pq.started_utc) <= at(run.start_utc) && at(run.end_utc) <= at(pq.completed_utc), run.run_id);
      assert.ok(inOrder(run.start_utc, run.end_utc), run.run_id);
      assert.notEqual(run.performed_by, run.verified_by, run.run_id);
    }

    // PQ covers the settings that the first master record allows. The second one differs as its change request says.
    const [first, second] = records.master_packaging_records.toSorted((a, b) => at(a.effective_utc) - at(b.effective_utc));
    for (const { setting, low, high } of first.limits) {
      const used = records.pq_runs.map((run) => run.settings[setting]);
      assert.deepEqual([Math.min(...used), Math.max(...used)], [low, high], setting);
    }
    const { title } = find(records.change_requests, "change_request_id", second.change_request_id);
    assert.deepEqual([first, second].map((master) => String(limitOf(master, SPEED).high)), title.match(/from (\d+) to (\d+)/).slice(1));
    assert.equal(first.superseded_utc, second.effective_utc);

    lots.forEach((lot, i) => {
      const inForce = records.master_packaging_records.filter((master) => [lot.start_utc, lot.end_utc].every((utc) => isInForce(master, at(utc))));
      assert.deepEqual(inForce.map((master) => master.master_revision_id), [lot.master_revision_id], lot.record_id);
      assert.ok(inOrder(lots[i - 1]?.end_utc ?? machine.released_for_use_utc, lot.start_utc, lot.end_utc, lot.released_utc ?? scenario.as_of_utc), lot.record_id);
      assert.equal(lot.status === "RELEASED", lot.released_utc !== null && lot.released_by !== null, lot.record_id);
      assert.notEqual(lot.operator, lot.checked_by, lot.record_id);
      for (const limit of machine.design_limits) assert.ok(isWithin(lot.settings[limit.setting], limit), lot.record_id);
    });

    for (const work of records.part_replacements) {
      assert.notEqual(work.performed_by, work.approved_by, work.work_order_id);
      assert.ok(!lots.some((lot) => inOrder(lot.start_utc, work.performed_utc, lot.end_utc)), work.work_order_id);
      if (work.change_request_id === null) continue;
      const request = find(records.change_requests, "change_request_id", work.change_request_id);
      assert.ok(inOrder(request.approved_utc, work.performed_utc, request.closed_utc), work.work_order_id);
    }
  },
});
