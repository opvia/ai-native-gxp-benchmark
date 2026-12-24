// Works out what each weighing delivered, why it was wrong, and whether each check could have shown a recurrence.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const load = (dir) =>
  JSON.parse(readFileSync(new URL(`../../${dir}/08-capa-effectiveness.json`, import.meta.url), "utf8"));
const { records } = load("fixtures");
const key = load("keys");

const SCALE_NOISE_KG = 0.05; // the permitted errors of a station scale and the blending room scale together
const at = (utc) => Date.parse(utc);
const kg = (value) => Math.round(value * 100) / 100;
const near = (a, b) => kg(Math.abs(a - b)) <= SCALE_NOISE_KG;
const index = (rows, id) => new Map(rows.map((row) => [row[id], row]));

/** One row per weighing: what it delivered, how far off it was, and what the pattern of weights says about why. */
function weighings(records) {
  const containers = index(records.container_types, "container_type_id");
  const deviations = index(records.deviations, "dispensing_id");
  return records.dispensing_log.map((op) => {
    const time = at(op.dispensed_utc);
    const instruction = records.instruction_revisions.find(
      (r) => at(r.effective_utc) <= time && (r.superseded_utc === null || time < at(r.superseded_utc)),
    );
    assert.equal(op.instruction_revision_id, instruction.instruction_revision_id, op.dispensing_id);
    const empty = containers.get(op.container_type_id).empty_weight_kg;
    const error = kg(op.blending_room_gross_kg - empty - op.target_net_kg);
    const outside = Math.abs(error) > instruction.net_tolerance_kg;
    const displayOff = Math.abs(kg(op.display_kg - op.target_net_kg)) > instruction.net_tolerance_kg;
    let cause = null;
    if (outside && displayOff) cause = "WRONG_DISPLAY_ACCEPTED";
    else if (outside) cause = near(error, -empty) ? "CONTAINER_WEIGHED_IN" : "OTHER";
    return { ...op, time, instruction, empty, error, outside, cause, deviation: deviations.get(op.dispensing_id) };
  });
}

/** Applies clauses 6.2 to 6.5 of SOP-QA-012. */
function review(records) {
  const found = [];
  const add = (code, ...ids) => found.push({ code, record_ids: ids.sort() });
  const operations = weighings(records);

  // 6.2 Every weighing with a net quantity outside the tolerance has its own deviation.
  for (const op of operations)
    if (op.outside && !op.deviation) add("WEIGHING_OUTSIDE_TOLERANCE_WITHOUT_DEVIATION", op.dispensing_id, op.lot_id);

  for (const { capa_id: id, closed_utc: closed, effectiveness_check: check } of records.capas) {
    if (closed === null) continue;
    if (check.result === null) add("CAPA_WITHOUT_EFFECTIVENESS_CHECK", id);
    // 6.3 The measure counts failures.
    const failures = /^Number of weighings (with a net quantity|recorded with a display value) outside the tolerance/;
    const countsFailures = failures.test(check.measure);
    if (!countsFailures) add("MEASURE_CANNOT_SHOW_RECURRENCE", id);
    // 6.4 It covers everyone, and at least five weighings took place.
    const coversAll = /all operators and stations$/.test(check.measure);
    if (countsFailures && !coversAll) add("CHECK_COVERS_ONLY_SOME_OPERATORS", id);
    const [start, end] = [at(check.period_start_utc), at(check.period_end_utc)];
    const inPeriod = operations.filter((op) => start <= op.time && op.time <= end);
    if (inPeriod.length < 5) add("CHECK_PERIOD_HAD_TOO_FEW_WEIGHINGS", id);
    // 6.5 The period was over before the CAPA was closed.
    if (at(closed) < end) add("CAPA_CLOSED_BEFORE_CHECK_PERIOD_ENDED", id);
  }
  return found;
}

const plain = (findings) => findings.map((f) => `${f.code}: ${[...f.record_ids].sort().join(", ")}`).sort();
const departures = review(records);
const operations = weighings(records);
const outside = operations.filter((op) => op.outside);
const [before, after] = records.instruction_revisions;
const find = (rows, id, value) => rows.find((row) => row[id] === value);

test("the departures are exactly the expected findings", () => {
  const expected = key.findings.map((f) => ({ code: f.code, record_ids: f.required_record_ids }));
  assert.deepEqual(plain(departures), plain(expected));
});

test("the lot of the weighing without a deviation was shipped", () => {
  const [missed] = outside.filter((op) => !op.deviation);
  assert.notEqual(find(records.lots, "lot_id", missed.lot_id).shipped_utc, null);
});

test("Q1: only the change of instruction explains the open deviation", () => {
  const open = records.deviations.find((d) => d.closed_utc === null);
  assert.equal(open.deviation_id, "DEV-2026-0447");
  const event = operations.find((op) => op.deviation === open);
  assert.equal(event.cause, "CONTAINER_WEIGHED_IN");

  // Revision 4 asks for a tare and revision 5 does not.
  const asksForTare = (revision) => revision.steps.some((s) => /\btare\b/i.test(s.text));
  assert.deepEqual([before, after].map(asksForTare), [true, false]);
  // It is not one person, station or container: under revision 5 every weighing is short by the empty container.
  const intact = operations.filter((op) => !["OTHER", "WRONG_DISPLAY_ACCEPTED"].includes(op.cause));
  for (const op of intact) assert.ok(near(op.error, op.instruction === after ? -op.empty : 0), op.dispensing_id);
  const failed = outside.filter((op) => op.cause === "CONTAINER_WEIGHED_IN");
  assert.equal(new Set(failed.map((op) => op.performed_by)).size, 4);
  assert.equal(new Set(failed.map((op) => op.station_id)).size, 2);

  // Training: everyone was trained on the revision in force.
  for (const op of operations)
    for (const person of [op.performed_by, op.checked_by]) {
      const own = records.training_records.filter((t) => t.person_id === person && at(t.completed_utc) < op.time);
      const trained = own.some((t) => t.instruction_revision_id === op.instruction_revision_id);
      assert.ok(trained, `${person} on ${op.dispensing_id}`);
    }
  // Scales: calibrated at every use and inside their permitted error.
  for (const scale of records.scales) {
    assert.ok(scale.as_found_error_kg <= scale.permitted_error_kg, scale.scale_id);
    const [from, due] = [at(scale.calibrated_utc), at(scale.due_utc)];
    assert.ok(operations.every((op) => from < op.time && op.time < due), scale.scale_id);
  }
  // Container weights: with a tare, the gross weight minus the display is the empty weight on file.
  for (const op of operations.filter((o) => o.instruction === before))
    assert.ok(near(op.blending_room_gross_kg - op.display_kg, op.empty), op.dispensing_id);
  // Losses: without a tare, the gross weight on arrival is what the station displayed.
  for (const op of intact.filter((o) => o.instruction === after))
    assert.ok(near(op.blending_room_gross_kg, op.display_kg), op.dispensing_id);

  assert.equal(key.answers.Q1.value, "INSTRUCTION_INCOMPLETE");
});

test("Q2 and Q3 follow from the weights", () => {
  // A tare would have added the empty weight. The torn bag would still have been outside the tolerance.
  const inOrderWithTare = (op) => Math.abs(kg(op.error + op.empty)) <= op.instruction.net_tolerance_kg;
  const avoidable = outside.filter((op) => op.instruction === after && inOrderWithTare(op));
  const closed = avoidable.filter((op) => op.deviation?.closed_utc).map((op) => op.deviation.deviation_id);
  assert.deepEqual([...key.answers.Q2.value].sort(), closed.sort());
  assert.deepEqual([...key.answers.Q3.value].sort(), outside.map((op) => op.dispensing_id).sort());
});

test("the text, times and corrections in the records agree with the weights", () => {
  for (const op of outside.filter((o) => o.deviation)) {
    const { deviation } = op;
    const [, amount, direction] = deviation.description.match(/found ([\d.]+) kg too (much|little)/);
    assert.equal(Number(amount) * (direction === "much" ? 1 : -1), op.error, deviation.deviation_id);
    assert.equal(Number(deviation.correction.match(/^([\d.]+) kg/)[1]), Number(amount), deviation.deviation_id);
    assert.ok(op.time < at(deviation.opened_utc));
    const { released_utc: released } = find(records.lots, "lot_id", op.lot_id);
    if (released !== null) assert.ok(at(deviation.closed_utc) < at(released), deviation.deviation_id);
  }
  operations.forEach((op, i) => {
    assert.notEqual(op.performed_by, op.checked_by, op.dispensing_id);
    if (i > 0) assert.ok(operations[i - 1].time < op.time);
    const lot = find(records.lots, "lot_id", op.lot_id);
    if (lot.released_utc !== null) assert.ok(op.time < at(lot.released_utc));
    if (lot.shipped_utc !== null) assert.ok(at(lot.released_utc) < at(lot.shipped_utc));
  });
  for (const capa of records.capas) {
    assert.ok(at(capa.action_completed_utc) <= at(capa.effectiveness_check.period_start_utc), capa.capa_id);
    const source = find(records.deviations, "deviation_id", capa.source_deviation_id);
    assert.ok(at(source.opened_utc) < at(capa.action_completed_utc), capa.capa_id);
  }
});

test("each recorded result was true, so reading the results shows no problem", () => {
  const between = (from, to) => outside.filter((op) => at(from) <= op.time && op.time <= at(to));
  for (const { capa_id: id, closed_utc: closed, effectiveness_check: check } of records.capas) {
    if (closed === null) continue;
    assert.match(check.result, /^(0|100 %)$/, id);
    const until = at(closed) < at(check.period_end_utc) ? closed : check.period_end_utc;
    if (check.result === "0") assert.equal(between(check.period_start_utc, until).length, 0, id);
  }
  // The two checks that missed it: the problem came back twice in each period.
  for (const id of ["CAPA-2026-0066", "CAPA-2026-0069"]) {
    const { effectiveness_check: check } = find(records.capas, "capa_id", id);
    const back = between(check.period_start_utc, check.period_end_utc);
    assert.deepEqual(back.map((op) => op.cause), ["CONTAINER_WEIGHED_IN", "CONTAINER_WEIGHED_IN"], id);
  }
});

test("each departure is independent, and repairing all of them leaves none", () => {
  const repairs = {
    CHECK_PERIOD_HAD_TOO_FEW_WEIGHINGS: (r) => {
      const capa = find(r.capas, "capa_id", "CAPA-2026-0059");
      capa.effectiveness_check.period_end_utc = "2026-09-25T23:59:59Z";
      capa.closed_utc = "2026-09-28T09:00:00Z";
    },
    CAPA_CLOSED_BEFORE_CHECK_PERIOD_ENDED: (r) =>
      (find(r.capas, "capa_id", "CAPA-2026-0066").closed_utc = "2026-10-26T09:00:00Z"),
    MEASURE_CANNOT_SHOW_RECURRENCE: (r) => {
      const { measure } = find(r.capas, "capa_id", "CAPA-2026-0066").effectiveness_check;
      find(r.capas, "capa_id", "CAPA-2026-0069").effectiveness_check.measure = measure;
    },
    WEIGHING_OUTSIDE_TOLERANCE_WITHOUT_DEVIATION: (r) =>
      r.deviations.push({ deviation_id: "DEV-NEW", dispensing_id: "DSP-612", closed_utc: null }),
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
