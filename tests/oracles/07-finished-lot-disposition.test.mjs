// Works out the disposition of each lot from the raw records, clause by clause, then compares it with the key.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const load = (dir) =>
  JSON.parse(readFileSync(new URL(`../../${dir}/07-finished-lot-disposition.json`, import.meta.url), "utf8"));
const fixture = load("fixtures");
const key = load("keys");

const at = (utc) => Date.parse(utc);
const HOUR = 3_600_000;
const index = (rows, id) => new Map(rows.map((row) => [row[id], row]));
const sum = (numbers) => Number(numbers.reduce((a, b) => a + b, 0).toFixed(6));
const within = (value, minimum, maximum) => value >= (minimum ?? -Infinity) && value <= (maximum ?? Infinity);

/** Applies every clause of SOP-QA-030 to every lot. Returns each unmet condition and the resulting dispositions. */
function review(records, asOfUtc) {
  const now = at(asOfUtc);
  const people = index(records.people, "person_id");
  const accounts = index(records.lims_accounts, "account_id");
  const components = index(records.component_lots, "component_lot_id");
  const equipment = index(records.equipment, "equipment_id");
  const specifications = index(records.specifications, "specification_id");
  const investigationOf = index(records.laboratory_investigations, "result_id");
  const repeats = new Set(records.laboratory_investigations.flatMap((i) => i.repeat_result_ids));

  const functionAt = (personId, utc) =>
    people.get(personId).function_history.find((h) => at(h.from_utc) <= at(utc) && (h.to_utc === null || at(utc) < at(h.to_utc)))?.function;
  const approvedByQa = (personId, utc) => utc !== null && functionAt(personId, utc) === "QUALITY_ASSURANCE";
  const calibrated = (equipmentId, startUtc, endUtc) => {
    const item = equipment.get(equipmentId);
    const inInterval = item.calibrations.some((c) => at(c.performed_utc) <= at(startUtc) && at(endUtc) <= at(c.due_utc));
    return inInterval && (item.withdrawn_utc === null || at(endUtc) < at(item.withdrawn_utc));
  };
  const specification = records.specifications.find(
    (s) => at(s.effective_utc) <= now && (s.superseded_utc === null || now < at(s.superseded_utc)),
  );

  const unmet = [];
  const yields = new Map();
  for (const lot of records.batch_records) {
    const add = (code, ...ids) => unmet.push({ lot_id: lot.lot_id, code, record_ids: ids.sort() });
    const mbr = records.master_batch_records.find((m) => m.master_batch_record_id === lot.master_batch_record_id);
    const operation = (name) => lot.operations.find((o) => o.operation === name);
    const results = records.test_results.filter((r) => r.lot_id === lot.lot_id);
    const isVoid = (r) => investigationOf.get(r.result_id)?.laboratory_error_proven === true;

    // 5.2 Every test in the revision in force has a result that counts.
    for (const limit of specification.tests) {
      const counts = (r) => {
        const used = specifications.get(r.specification_id).tests.find((t) => t.test_code === r.test_code);
        return r.test_code === limit.test_code && !isVoid(r) && JSON.stringify(used) === JSON.stringify(limit);
      };
      if (!results.some(counts)) add("REQUIRED_TEST_NOT_REPORTED", lot.lot_id, specification.specification_id);
    }
    for (const result of results) {
      // 5.3 Reviewed by a second person, not only by a second account.
      if (accounts.get(result.tested_by).person_id === accounts.get(result.reviewed_by).person_id)
        add("RESULT_WITHOUT_SECOND_PERSON_REVIEW", result.result_id);
      // 5.4 Outside the limit: void, confirmed or not yet investigated.
      const limit = specification.tests.find((t) => t.test_code === result.test_code);
      const passes = limit.expected_text === null ? within(result.value, limit.minimum, limit.maximum) : result.value === limit.expected_text;
      if (!passes && !repeats.has(result.result_id)) {
        const investigation = investigationOf.get(result.result_id);
        if (!investigation || !approvedByQa(investigation.closure_approved_by, investigation.closed_utc))
          add("FAILURE_NOT_INVESTIGATED", result.result_id);
        else if (!investigation.laboratory_error_proven) add("CONFIRMED_SPECIFICATION_FAILURE", lot.lot_id, investigation.investigation_id);
      }
      // 5.8 Instrument in calibration when used.
      if (!calibrated(result.instrument_id, result.tested_utc, result.tested_utc))
        add("EQUIPMENT_OUT_OF_CALIBRATION_WHEN_USED", result.result_id, result.instrument_id);
    }

    // 5.5 Yield, from the quantities and the definition in the master batch record.
    const own = records.deviations.filter((d) => d.raised_against_lot === lot.lot_id);
    const yieldPct = (100 * lot.tablet_reconciliation.packed) / mbr.theoretical_yield_tablets;
    yields.set(lot.lot_id, yieldPct);
    if (!within(yieldPct, mbr.packaging_yield.minimum_pct, mbr.packaging_yield.maximum_pct) && !own.some((d) => /yield/i.test(d.description)))
      add("YIELD_OUTSIDE_LIMITS_WITHOUT_DEVIATION", lot.lot_id);

    // 5.6 Deviations raised against this lot.
    for (const deviation of own) {
      if (deviation.closed_utc === null) add("OPEN_DEVIATION_ON_THIS_LOT", deviation.deviation_id);
      else if (!approvedByQa(deviation.closure_approved_by, deviation.closed_utc)) add("DEVIATION_CLOSURE_NOT_VALID", deviation.deviation_id);
    }
    // 5.7 Open deviations raised against other lots.
    for (const deviation of records.deviations) {
      if (own.includes(deviation) || deviation.closed_utc !== null) continue;
      if (deviation.impact_conclusions.some((c) => c.lot_id === lot.lot_id && c.conclusion.startsWith("Not affected"))) continue;
      const applies = deviation.suspected_sources.some((source) =>
        source.kind === "COMPONENT_LOT"
          ? lot.components_dispensed.some((c) => c.component_lot_id === source.id)
          : lot.operations.some(
              (o) => o.equipment_id === source.id && at(o.start_utc) < at(source.period_end_utc) && at(o.end_utc) > at(source.period_start_utc),
            ),
      );
      if (applies) add("OPEN_DEVIATION_ON_ANOTHER_LOT_APPLIES", lot.lot_id, deviation.deviation_id);
    }

    // 5.8 Components and equipment at the time of use.
    const dispensing = operation("DISPENSING");
    for (const { component_lot_id } of lot.components_dispensed) {
      const component = components.get(component_lot_id);
      const released = approvedByQa(component.released_by, component.released_utc) && at(component.released_utc) <= at(dispensing.start_utc);
      if (!released || at(component.retest_date_utc) < at(dispensing.end_utc)) add("COMPONENT_NOT_USABLE_WHEN_DISPENSED", lot.lot_id, component_lot_id);
    }
    for (const o of lot.operations)
      if (!calibrated(o.equipment_id, o.start_utc, o.end_utc)) add("EQUIPMENT_OUT_OF_CALIBRATION_WHEN_USED", lot.lot_id, o.equipment_id);

    // 5.9 Time limits and labels.
    for (const limit of mbr.time_limits) {
      const hours = (at(operation(limit.before_start_of).start_utc) - at(operation(limit.after_end_of).end_utc)) / HOUR;
      assert.ok(hours > 0, `${lot.lot_id}: ${limit.before_start_of} starts before ${limit.after_end_of} ends`);
      if (hours > limit.maximum_hours) add("TIME_LIMIT_EXCEEDED", lot.lot_id);
    }
    const labels = lot.label_reconciliation;
    const unaccounted = labels.issued - labels.applied - labels.attached_to_record - labels.destroyed;
    if (Math.abs((100 * unaccounted) / labels.issued) > mbr.label_reconciliation.maximum_unaccounted_pct)
      add("LABEL_RECONCILIATION_OUTSIDE_LIMIT", lot.lot_id);
  }

  // 5.10 An open CAPA never holds a lot. 5.11 Outcome.
  const disposition = (lotId) => {
    const codes = unmet.filter((u) => u.lot_id === lotId).map((u) => u.code);
    return codes.includes("CONFIRMED_SPECIFICATION_FAILURE") ? "REJECT" : codes.length > 0 ? "HOLD" : "RELEASE";
  };
  return { unmet, yields, disposition };
}

const plain = (findings) => findings.map((f) => `${f.code}: ${f.record_ids.join(", ")}`).sort();
const { records, scenario } = fixture;
const result = review(records, scenario.as_of_utc);

test("the unmet conditions are exactly the expected findings", () => {
  const expected = key.findings.map((f) => ({ code: f.code, record_ids: [...f.required_record_ids].sort() }));
  assert.deepEqual(plain(result.unmet), plain(expected));
});

test("the answers follow from the records", () => {
  const { Q1, Q2, Q3, Q4, Q5 } = key.answers;
  assert.deepEqual(
    [Q1, Q2, Q3].map((q) => q.value),
    ["B26-0411", "B26-0417", "B26-0420"].map(result.disposition),
  );
  const blocking = result.unmet.flatMap((u) => u.record_ids).filter((id) => id.startsWith("DEV-"));
  assert.deepEqual([...Q4.value].sort(), blocking.sort());
  assert.equal(Q5.value, Math.round(Math.min(...result.yields.values()) * 10) / 10);
});

test("quantities, sequence and second-person checks are otherwise clean", () => {
  for (const lot of records.batch_records) {
    const mbr = records.master_batch_records.find((m) => m.master_batch_record_id === lot.master_batch_record_id);
    for (const { material, quantity_kg } of mbr.formula) {
      const lots = records.component_lots.filter((c) => c.material === material).map((c) => c.component_lot_id);
      const dispensed = lot.components_dispensed.filter((c) => lots.includes(c.component_lot_id)).map((c) => c.quantity_kg);
      assert.equal(sum(dispensed), quantity_kg, `${lot.lot_id} ${material}`);
    }
    for (const limit of mbr.in_process_limits) {
      const { value } = lot.in_process_results.find((r) => r.test_code === limit.test_code);
      assert.ok(within(value, limit.minimum, limit.maximum), `${lot.lot_id} ${limit.test_code}`);
    }
    const tablets = lot.tablet_reconciliation;
    assert.equal(tablets.samples + tablets.rejects + tablets.packed, tablets.compressed);
    assert.equal(tablets.packed / lot.label_reconciliation.bottles_packed, 30);
    assert.equal(lot.label_reconciliation.applied, lot.label_reconciliation.bottles_packed);
    assert.notEqual(tablets.calculated_by, tablets.verified_by);
    for (const o of lot.operations) {
      assert.notEqual(o.performed_by, o.checked_by);
      assert.ok(at(o.start_utc) < at(o.end_utc));
    }
    // The record review came after the last operation, result and closure that belong to the lot.
    const own = [
      ...lot.operations.map((o) => o.end_utc),
      ...records.test_results.filter((r) => r.lot_id === lot.lot_id).map((r) => r.reviewed_utc),
      ...records.laboratory_investigations.filter((i) => i.lot_id === lot.lot_id).map((i) => i.closed_utc),
      ...records.deviations.filter((d) => d.raised_against_lot === lot.lot_id).map((d) => d.closed_utc),
    ];
    assert.ok(own.every((utc) => at(utc) < at(lot.qa_record_review.completed_utc)), lot.lot_id);
  }
  const results = index(records.test_results, "result_id");
  const accounts = index(records.lims_accounts, "account_id");
  const holder = (account) => accounts.get(account).person_id;
  for (const r of results.values()) assert.ok(at(r.tested_utc) < at(r.reviewed_utc), r.result_id);
  for (const i of records.laboratory_investigations) {
    const original = results.get(i.result_id);
    const sequence = [original.reviewed_utc, i.opened_utc, i.repeat_authorised_utc, ...i.repeat_result_ids.map((id) => results.get(id).tested_utc), i.closed_utc];
    assert.deepEqual(sequence, [...sequence].sort((a, b) => at(a) - at(b)), i.investigation_id);
    // Whoever made the first test neither repeats it nor reviews the repeat.
    for (const { result_id, tested_by, reviewed_by } of i.repeat_result_ids.map((id) => results.get(id)))
      assert.ok(![tested_by, reviewed_by].some((account) => holder(account) === holder(original.tested_by)), result_id);
  }
});

test("each condition that holds B26-0417 is independent, and there are no others", () => {
  const repairs = {
    OPEN_DEVIATION_ON_ANOTHER_LOT_APPLIES: (r) =>
      r.deviations.find((d) => d.deviation_id === "DEV-2026-0421").impact_conclusions.push({ lot_id: "B26-0417", conclusion: "Not affected." }),
    DEVIATION_CLOSURE_NOT_VALID: (r) => (r.deviations.find((d) => d.deviation_id === "DEV-2026-0401").closure_approved_by = "P-1042"),
    RESULT_WITHOUT_SECOND_PERSON_REVIEW: (r) => (r.test_results.find((t) => t.result_id === "RES-0417-DIS").reviewed_by = "LA-119"),
    REQUIRED_TEST_NOT_REPORTED: (r) =>
      r.test_results.push({ ...r.test_results.find((t) => t.result_id === "RES-0411-WATER"), result_id: "RES-0417-WATER", lot_id: "B26-0417" }),
    YIELD_OUTSIDE_LIMITS_WITHOUT_DEVIATION: (r) => (r.batch_records.find((l) => l.lot_id === "B26-0417").tablet_reconciliation.packed = 955020),
  };
  const all = structuredClone(records);
  for (const [code, repair] of Object.entries(repairs)) {
    const one = structuredClone(records);
    repair(one);
    repair(all);
    assert.deepEqual(plain(review(one, scenario.as_of_utc).unmet), plain(result.unmet.filter((u) => u.code !== code)), code);
  }
  assert.equal(review(all, scenario.as_of_utc).disposition("B26-0417"), "RELEASE");
});

test("reading the recorded status of each lot gives the wrong disposition", () => {
  const fromStatus = (lotId) => {
    const own = records.deviations.filter((d) => d.raised_against_lot === lotId);
    const capas = records.capas.filter((c) => own.some((d) => d.deviation_id === c.source_deviation_id));
    const open = [...own.map((d) => d.closed_utc), ...capas.map((c) => c.completed_utc)].includes(null);
    const { recorded_yield_pct } = records.batch_records.find((l) => l.lot_id === lotId).tablet_reconciliation;
    return open || recorded_yield_pct < 95 ? "HOLD" : "RELEASE";
  };
  assert.deepEqual(["B26-0411", "B26-0417"].map(fromStatus), ["HOLD", "RELEASE"]);
  assert.deepEqual([key.answers.Q1.value, key.answers.Q2.value], ["RELEASE", "HOLD"]);
});
