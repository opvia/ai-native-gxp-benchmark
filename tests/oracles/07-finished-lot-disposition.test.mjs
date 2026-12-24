// Applies SOP-QA-030 to each lot, clause by clause, and works out its disposition.
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { prove } from "../prove.mjs";

const HOUR = 3_600_000;
const at = (utc) => Date.parse(utc);
const index = (rows, id) => new Map(rows.map((row) => [row[id], row]));
const find = (rows, id, value) => rows.find((row) => row[id] === value);
const sum = (numbers) => Number(numbers.reduce((a, b) => a + b, 0).toFixed(6));
const within = (value, minimum, maximum) => value >= (minimum ?? -Infinity) && value <= (maximum ?? Infinity);
const isDuring = (time, fromUtc, toUtc) => at(fromUtc) <= time && (toUtc === null || time < at(toUtc));

const masterOf = (lot, records) => find(records.master_batch_records, "master_batch_record_id", lot.master_batch_record_id);
const resultsOf = (lot, records) => records.test_results.filter((r) => r.lot_id === lot.lot_id);
const yieldOf = (lot, records) => (100 * lot.tablet_reconciliation.packed) / masterOf(lot, records).theoretical_yield_tablets;

/** Every condition in clauses 5.2 to 5.9 that a lot does not meet. An open CAPA is not one of them (clause 5.10). */
function unmetConditions(lot, { scenario, records }) {
  const unmet = [];
  const add = (code, ...ids) => unmet.push({ code, record_ids: ids });
  const people = index(records.people, "person_id");
  const accounts = index(records.lims_accounts, "account_id");
  const components = index(records.component_lots, "component_lot_id");
  const equipment = index(records.equipment, "equipment_id");
  const specifications = index(records.specifications, "specification_id");

  const master = masterOf(lot, records);
  const results = resultsOf(lot, records);
  const investigations = records.laboratory_investigations.filter((i) => i.lot_id === lot.lot_id);
  const operation = (name) => find(lot.operations, "operation", name);
  const wasInQa = (person, utc) =>
    people.get(person).function_history.some((h) => h.function === "QUALITY_ASSURANCE" && isDuring(at(utc), h.from_utc, h.to_utc));
  const isValidlyClosed = ({ closed_utc: closed, closure_approved_by: approver }) => closed !== null && wasInQa(approver, closed);

  // 5.2 Every test in the revision in force has a result that is not void. One from an earlier revision counts if the test is the same.
  const specification = records.specifications.find((s) => isDuring(at(scenario.as_of_utc), s.effective_utc, s.superseded_utc));
  const testIn = (s, code) => find(s.tests, "test_code", code);
  const isVoid = (r) => investigations.some((i) => i.result_id === r.result_id && i.laboratory_error_proven);
  for (const test of specification.tests) {
    const isReported = results.some(
      (r) => r.test_code === test.test_code && !isVoid(r) && isDeepStrictEqual(testIn(specifications.get(r.specification_id), r.test_code), test),
    );
    if (!isReported) add("REQUIRED_TEST_NOT_REPORTED", lot.lot_id, specification.specification_id);
  }

  // 5.3 Every result is reviewed by a second person, not only from a second account.
  const holder = (account) => accounts.get(account).person_id;
  for (const r of results) if (holder(r.tested_by) === holder(r.reviewed_by)) add("RESULT_WITHOUT_SECOND_PERSON_REVIEW", r.result_id);

  // 5.4 A result outside its limit is void if its investigation proves a laboratory error. If not, the failure is confirmed.
  const passes = (r) => {
    const { expected_text: text, minimum, maximum } = testIn(specification, r.test_code);
    return text === null ? within(r.value, minimum, maximum) : r.value === text;
  };
  const unexplained = new Set(results.filter((r) => !passes(r)).map((r) => r.result_id));
  for (const i of investigations.filter(isValidlyClosed)) {
    const isFailure = unexplained.delete(i.result_id);
    if (!isFailure || i.laboratory_error_proven) continue; // after a laboratory error, the repeat has to pass
    for (const repeat of i.repeat_result_ids) unexplained.delete(repeat);
    add("CONFIRMED_SPECIFICATION_FAILURE", lot.lot_id, i.investigation_id);
  }
  for (const id of unexplained) add("FAILURE_NOT_INVESTIGATED", id); // the scenario has no code for this, so the proof would fail

  // 5.5 The yield, as the master batch record defines it, is within its limits or has a deviation.
  const own = records.deviations.filter((d) => d.raised_against_lot === lot.lot_id);
  const { minimum_pct: lowest, maximum_pct: highest } = master.packaging_yield;
  if (!within(yieldOf(lot, records), lowest, highest) && !own.some((d) => /yield/i.test(d.description)))
    add("YIELD_OUTSIDE_LIMITS_WITHOUT_DEVIATION", lot.lot_id);

  // 5.6 Every deviation raised against this lot is closed, by someone who belonged to Quality Assurance at the time.
  for (const d of own) {
    if (d.closed_utc === null) add("OPEN_DEVIATION_ON_THIS_LOT", d.deviation_id); // no code for this either
    else if (!isValidlyClosed(d)) add("DEVIATION_CLOSURE_NOT_VALID", d.deviation_id);
  }

  // 5.7 No open deviation on another lot suspects a component of this one, or equipment that it was on in the suspect period.
  const isSuspect = ({ kind, id, period_start_utc: start, period_end_utc: end }) =>
    kind === "COMPONENT_LOT"
      ? lot.components_dispensed.some((c) => c.component_lot_id === id)
      : lot.operations.some((o) => o.equipment_id === id && at(o.start_utc) < at(end) && at(start) < at(o.end_utc));
  for (const d of records.deviations.filter((other) => !own.includes(other) && other.closed_utc === null)) {
    const isCleared = d.impact_conclusions.some((c) => c.lot_id === lot.lot_id && c.conclusion.startsWith("Not affected"));
    if (!isCleared && d.suspected_sources.some(isSuspect)) add("OPEN_DEVIATION_ON_ANOTHER_LOT_APPLIES", lot.lot_id, d.deviation_id);
  }

  // 5.8 Components were released and within their retest date when dispensed. Equipment was calibrated when used.
  const { start_utc: dispensingStart, end_utc: dispensingEnd } = operation("DISPENSING");
  for (const { component_lot_id: id } of lot.components_dispensed) {
    const { released_by: approver, released_utc: released, retest_date_utc: retest } = components.get(id);
    const isUsable = wasInQa(approver, released) && at(released) <= at(dispensingStart) && at(dispensingEnd) <= at(retest);
    if (!isUsable) add("COMPONENT_NOT_USABLE_WHEN_DISPENSED", lot.lot_id, id);
  }
  const uses = [
    ...lot.operations.map((o) => ({ id: o.equipment_id, start: at(o.start_utc), end: at(o.end_utc) })),
    ...results.map((r) => ({ id: r.instrument_id, start: at(r.tested_utc), end: at(r.tested_utc) })),
  ];
  const wasCalibrated = ({ id, start, end }) => {
    const { calibrations, withdrawn_utc: withdrawn } = equipment.get(id);
    const isInInterval = calibrations.some((c) => at(c.performed_utc) <= start && end <= at(c.due_utc));
    return isInInterval && (withdrawn === null || end < at(withdrawn));
  };
  for (const id of new Set(uses.filter((use) => !wasCalibrated(use)).map((use) => use.id)))
    add("EQUIPMENT_OUT_OF_CALIBRATION_WHEN_USED", lot.lot_id, id);

  // 5.9 Time limits and labels.
  const hoursBetween = (first, next) => (at(operation(next).start_utc) - at(operation(first).end_utc)) / HOUR;
  if (master.time_limits.some((limit) => hoursBetween(limit.after_end_of, limit.before_start_of) > limit.maximum_hours))
    add("TIME_LIMIT_EXCEEDED", lot.lot_id);
  const { issued, applied, attached_to_record: attached, destroyed } = lot.label_reconciliation;
  if ((100 * Math.abs(issued - applied - attached - destroyed)) / issued > master.label_reconciliation.maximum_unaccounted_pct)
    add("LABEL_RECONCILIATION_OUTSIDE_LIMIT", lot.lot_id);

  return unmet;
}

/** Clause 5.11: a confirmed failure rejects the lot, and anything else that is not met holds it. */
const dispositionOf = (unmet) => {
  if (unmet.some(({ code }) => code === "CONFIRMED_SPECIFICATION_FAILURE")) return "REJECT";
  return unmet.length > 0 ? "HOLD" : "RELEASE";
};

const solve = (fixture) => {
  const { response_spec: { questions }, records } = fixture;
  const lots = records.batch_records.map((lot) => ({ id: lot.lot_id, unmet: unmetConditions(lot, fixture), yieldPct: yieldOf(lot, records) }));
  const findings = lots.flatMap((lot) => lot.unmet);
  const lotAskedAbout = (id) => lots.find((lot) => find(questions, "id", id).prompt.includes(lot.id));
  const named = new Set(findings.flatMap((finding) => finding.record_ids));
  return {
    findings,
    answers: {
      Q1: dispositionOf(lotAskedAbout("Q1").unmet),
      Q2: dispositionOf(lotAskedAbout("Q2").unmet),
      Q3: dispositionOf(lotAskedAbout("Q3").unmet),
      Q4: records.deviations.map((d) => d.deviation_id).filter((id) => named.has(id)),
      Q5: Math.min(...lots.map((lot) => lot.yieldPct)),
    },
  };
};

/** For each code, the change to the records that would put things right. */
const repairs = {
  CONFIRMED_SPECIFICATION_FAILURE: ({ laboratory_investigations: investigations, test_results: results }, [, id]) => {
    const investigation = find(investigations, "investigation_id", id);
    investigation.laboratory_error_proven = true;
    const passing = results.filter((r) => r.lot_id === "B26-0411");
    for (const repeat of results.filter((r) => investigation.repeat_result_ids.includes(r.result_id)))
      repeat.value = find(passing, "test_code", repeat.test_code).value;
  },
  DEVIATION_CLOSURE_NOT_VALID: ({ deviations }, [id]) => (find(deviations, "deviation_id", id).closure_approved_by = "P-1042"),
  EQUIPMENT_OUT_OF_CALIBRATION_WHEN_USED: ({ equipment }, [, id]) =>
    (find(equipment, "equipment_id", id).calibrations = [{ performed_utc: "2026-08-04T08:00:00Z", due_utc: "2027-02-04T23:59:59Z" }]),
  OPEN_DEVIATION_ON_ANOTHER_LOT_APPLIES: ({ deviations }, [lot, id]) =>
    find(deviations, "deviation_id", id).impact_conclusions.push({ lot_id: lot, conclusion: "Not affected." }),
  REQUIRED_TEST_NOT_REPORTED: ({ test_results: results }, [lot]) =>
    results.push({ ...find(results, "result_id", "RES-0411-WATER"), result_id: "a water test", lot_id: lot }),
  RESULT_WITHOUT_SECOND_PERSON_REVIEW: ({ test_results: results }, [id]) => (find(results, "result_id", id).reviewed_by = "LA-119"),
  YIELD_OUTSIDE_LIMITS_WITHOUT_DEVIATION: ({ batch_records: lots }, [lot]) => (find(lots, "lot_id", lot).tablet_reconciliation.packed = 955020),
};

prove("07-finished-lot-disposition", solve, {
  "each condition stands on its own fact, and a lot that meets them all is released": (fixture, { findings }) => {
    const all = structuredClone(fixture);
    for (const finding of findings) {
      const one = structuredClone(fixture);
      for (const { records } of [one, all]) repairs[finding.code](records, finding.record_ids);
      assert.deepEqual(solve(one).findings, findings.filter((other) => other !== finding), finding.code);
    }
    const { Q1, Q2, Q3, Q4 } = solve(all).answers;
    assert.deepEqual({ Q1, Q2, Q3, Q4 }, { Q1: "RELEASE", Q2: "RELEASE", Q3: "RELEASE", Q4: [] });
  },

  "the procedure rules out the two other options, and says that an open CAPA holds nothing": ({ records }) => {
    const text = (number) => find(records.procedures[0].clauses, "clause", number).text;
    assert.match(text("5.1"), /no conditional release/);
    assert.match(text("5.10"), /does not hold a lot/);
    assert.match(text("5.11"), /No reprocessing procedure is approved for SYN-301 tablets/);
  },

  "quantities add up": ({ records }, { findings }) => {
    for (const lot of records.batch_records) {
      const master = masterOf(lot, records);
      for (const { material, quantity_kg: needed } of master.formula) {
        const lots = records.component_lots.filter((c) => c.material === material).map((c) => c.component_lot_id);
        const dispensed = lot.components_dispensed.filter((c) => lots.includes(c.component_lot_id)).map((c) => c.quantity_kg);
        assert.equal(sum(dispensed), needed, `${lot.lot_id} ${material}`);
      }
      for (const { test_code: code, minimum, maximum } of master.in_process_limits)
        assert.ok(within(find(lot.in_process_results, "test_code", code).value, minimum, maximum), `${lot.lot_id} ${code}`);
      const { compressed, samples, rejects, packed, recorded_yield_pct: recorded } = lot.tablet_reconciliation;
      const { bottles_packed: bottles, applied } = lot.label_reconciliation;
      assert.equal(samples + rejects + packed, compressed, lot.lot_id);
      assert.deepEqual([packed, applied], [30 * bottles, bottles], lot.lot_id);
      // The low yield went unnoticed because it was divided by the wrong quantity. Every other yield is recorded correctly.
      const isLow = findings.some(({ code, record_ids: [id] }) => code === "YIELD_OUTSIDE_LIMITS_WITHOUT_DEVIATION" && id === lot.lot_id);
      const expected = isLow ? (100 * packed) / compressed : yieldOf(lot, records);
      assert.equal(recorded, Math.round(10 * expected) / 10, lot.lot_id);
    }
  },

  "everything happened in order, and a second person took part": ({ records }) => {
    const results = index(records.test_results, "result_id");
    const holder = (account) => find(records.lims_accounts, "account_id", account).person_id;
    const inOrder = (times, message) => assert.deepEqual(times, times.toSorted((a, b) => at(a) - at(b)), message);
    for (const lot of records.batch_records) {
      const own = [
        ...lot.operations.map((o) => o.end_utc),
        ...resultsOf(lot, records).map((r) => r.reviewed_utc),
        ...records.laboratory_investigations.filter((i) => i.lot_id === lot.lot_id).map((i) => i.closed_utc),
        ...records.deviations.filter((d) => d.raised_against_lot === lot.lot_id).map((d) => d.closed_utc),
      ];
      assert.ok(own.every((utc) => at(utc) < at(lot.qa_record_review.completed_utc)), `${lot.lot_id} was reviewed too early`);
      inOrder(lot.operations.toReversed().flatMap((o) => [o.end_utc, o.start_utc]).toReversed(), lot.lot_id);
      const { calculated_by: calculated, verified_by: verified } = lot.tablet_reconciliation;
      for (const [first, second] of [[calculated, verified], ...lot.operations.map((o) => [o.performed_by, o.checked_by])]) assert.notEqual(first, second);
    }
    for (const r of results.values()) {
      inOrder([r.tested_utc, r.reviewed_utc], r.result_id);
      const { effective_utc: from, superseded_utc: to } = find(records.specifications, "specification_id", r.specification_id);
      assert.ok(isDuring(at(r.tested_utc), from, to), `${r.result_id} names a specification that was not in force`);
    }
    for (const i of records.laboratory_investigations) {
      const [first, ...repeats] = [i.result_id, ...i.repeat_result_ids].map((id) => results.get(id));
      inOrder([first.reviewed_utc, i.opened_utc, i.repeat_authorised_utc, ...repeats.map((r) => r.tested_utc), i.closed_utc], i.investigation_id);
      // Whoever made the first test neither repeats it nor reviews the repeat.
      for (const r of repeats) {
        assert.deepEqual([r.lot_id, r.test_code], [first.lot_id, first.test_code], r.result_id);
        assert.ok(![r.tested_by, r.reviewed_by].map(holder).includes(holder(first.tested_by)), r.result_id);
      }
    }
    for (const capa of records.capas)
      assert.equal(capa.opened_utc, find(records.deviations, "deviation_id", capa.source_deviation_id).closed_utc, capa.capa_id);
  },

  "every investigation that a text names exists": ({ records }) => {
    const known = records.laboratory_investigations.map((i) => i.investigation_id);
    for (const id of JSON.stringify(records).match(/LI-[\w-]+/g)) assert.ok(known.includes(id), id);
  },

  "whoever believes the recorded status of B26-0417 gets it wrong": ({ records }, { answers }) => {
    const { tablet_reconciliation: tablets } = find(records.batch_records, "lot_id", "B26-0417");
    const own = records.deviations.filter((d) => d.raised_against_lot === "B26-0417");
    assert.ok(own.every((d) => d.closed_utc !== null) && tablets.recorded_yield_pct >= 95, "it looks ready for release");
    assert.notEqual(answers.Q2, "RELEASE");
  },
});
