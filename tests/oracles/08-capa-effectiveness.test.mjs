// Works out what each weighing delivered, why it was wrong, and whether each check could have shown a recurrence.
import assert from "node:assert/strict";
import { prove } from "../prove.mjs";

const SCALE_NOISE_KG = 0.05; // the permitted errors of a station scale and the blending room scale together
const MIN_WEIGHINGS_IN_CHECK = 5;
const at = (utc) => Date.parse(utc);
const kg = (value) => Math.round(value * 100) / 100;
const near = (a, b) => kg(Math.abs(a - b)) <= SCALE_NOISE_KG;
const index = (rows, id) => new Map(rows.map((row) => [row[id], row]));

/** One row per weighing, in order of time: what it delivered, how far off it was, and why. */
function weighings(records) {
  const containers = index(records.container_types, "container_type_id");
  const deviations = index(records.deviations, "dispensing_id");
  const lots = index(records.lots, "lot_id");
  const blendingRoom = records.scales.find((scale) => /^Blending room/.test(scale.location));

  const rows = records.dispensing_log.map((op) => {
    const time = at(op.dispensed_utc);
    const revision = records.instruction_revisions.find(
      (r) => at(r.effective_utc) <= time && (r.superseded_utc === null || time < at(r.superseded_utc)),
    );
    assert.equal(op.instruction_revision_id, revision.instruction_revision_id, op.dispensing_id);
    const empty = containers.get(op.container_type_id).empty_weight_kg;
    const isOff = (kilograms) => Math.abs(kg(kilograms)) > revision.net_tolerance_kg;
    const error = kg(op.blending_room_gross_kg - empty - op.target_net_kg);

    const scales = [records.scales.find((scale) => scale.scale_id === op.station_id), blendingRoom];
    const training = [op.performed_by, op.checked_by].map((person) => {
      const own = records.training_records.filter((t) => t.person_id === person && t.instruction_revision_id === op.instruction_revision_id);
      return own.sort((a, b) => at(a.completed_utc) - at(b.completed_utc))[0];
    });
    const weighing = {
      ...op, time, empty, error,
      tare: revision.steps.some((step) => /\btare\b/i.test(step.text)),
      outside: isOff(error),
      displayOff: isOff(op.display_kg - op.target_net_kg),
      badScales: scales.filter((s) => s.as_found_error_kg > s.permitted_error_kg || time < at(s.calibrated_utc) || at(s.due_utc) < time),
      lateTraining: training.filter((t) => at(t.completed_utc) > time),
      deviation: deviations.get(op.dispensing_id),
      lot: lots.get(op.lot_id),
    };
    return { ...weighing, cause: weighing.outside ? causeOf(weighing) : null };
  });
  return rows.sort((a, b) => a.time - b.time);
}

/**
 * The cause that the weights show. The station displays the content alone if the container was tared, and
 * container and content together if not. The blending room weighs both. Human error comes last (clause 6.1).
 */
function causeOf({ badScales, error, empty, tare, displayOff, display_kg: display, blending_room_gross_kg: gross, lateTraining }) {
  if (badScales.length > 0) return "SCALE_READING_WRONG";
  const containerWeighedIn = near(error, -empty);
  if (containerWeighedIn && !tare) return "INSTRUCTION_INCOMPLETE";
  if (!containerWeighedIn && !displayOff) return gross < display ? "MATERIAL_LOST_AFTER_WEIGHING" : "CONTAINER_WEIGHT_ON_FILE_WRONG";
  return lateTraining.length > 0 ? "OPERATOR_NOT_TRAINED" : "OPERATOR_DID_NOT_FOLLOW_INSTRUCTION";
}

/** Whether the measure of a check would count a weighing. A measure of something else, such as training, counts none. */
function isCounted(measure, weighing) {
  if (measure.startsWith("Number of weighings with a net quantity outside the tolerance")) return weighing.outside;
  if (measure.startsWith("Number of weighings recorded with a display value outside the tolerance")) return weighing.displayOff;
  return false;
}

/** Applies clauses 6.2 to 6.5 of SOP-QA-012 to every weighing and every closed CAPA. */
function review(records) {
  const found = [];
  const add = (code, ...ids) => found.push({ code, record_ids: ids });
  const operations = weighings(records);

  for (const op of operations) {
    for (const scale of op.badScales) add("SCALE_OUT_OF_CALIBRATION_WHEN_USED", op.dispensing_id, scale.scale_id);
    for (const training of op.lateTraining) add("OPERATOR_NOT_TRAINED_WHEN_WEIGHING", op.dispensing_id, training.training_record_id);
    // 6.2 Every weighing with a net quantity outside the tolerance has its own deviation.
    if (op.outside && !op.deviation) add("WEIGHING_OUTSIDE_TOLERANCE_WITHOUT_DEVIATION", op.dispensing_id, op.lot_id);
  }

  for (const { capa_id: id, source_deviation_id: source, closed_utc: closed, effectiveness_check: check } of records.capas) {
    if (closed === null) continue;
    if (check.result === null) add("CAPA_WITHOUT_EFFECTIVENESS_CHECK", id);
    // 6.3 The check notices if the problem comes back, so it would have counted the weighing behind the CAPA.
    const failure = operations.find((op) => op.deviation?.deviation_id === source);
    const countsFailure = isCounted(check.measure, failure);
    if (!countsFailure) add("MEASURE_CANNOT_SHOW_RECURRENCE", id);
    // 6.4 It covers everyone, and at least five weighings took place.
    const coversAll = /all operators and stations$/.test(check.measure);
    if (countsFailure && !coversAll) add("CHECK_COVERS_ONLY_SOME_OPERATORS", id);
    if (during(check, operations).length < MIN_WEIGHINGS_IN_CHECK) add("CHECK_PERIOD_HAD_TOO_FEW_WEIGHINGS", id);
    // 6.5 The period was over before the CAPA was closed.
    if (at(closed) < at(check.period_end_utc)) add("CAPA_CLOSED_BEFORE_CHECK_PERIOD_ENDED", id);
  }
  return found;
}

const during = ({ period_start_utc: start, period_end_utc: end }, operations) =>
  operations.filter((op) => at(start) <= op.time && op.time <= at(end));

const solve = ({ records }) => {
  const outside = weighings(records).filter((op) => op.outside);
  const undecided = outside.find((op) => op.deviation?.closed_utc === null);
  const sameCause = outside.filter((op) => op.deviation?.closed_utc && op.cause === undecided.cause);
  return {
    findings: review(records),
    answers: {
      Q1: undecided.cause,
      Q2: sameCause.map((op) => op.deviation.deviation_id),
      Q3: outside.map((op) => op.dispensing_id),
    },
  };
};

/** For each code, the change to the records that would put things right. */
const later = (utc, days) => new Date(at(utc) + days * 24 * 3_600_000).toISOString();
const capaOf = (records, [id]) => records.capas.find((capa) => capa.capa_id === id);
const repairs = {
  CAPA_CLOSED_BEFORE_CHECK_PERIOD_ENDED: (records, ids) => {
    const capa = capaOf(records, ids);
    capa.closed_utc = later(capa.effectiveness_check.period_end_utc, 3);
  },
  CAPA_WITHOUT_EFFECTIVENESS_CHECK: (records, ids) => (capaOf(records, ids).effectiveness_check.result = "0"),
  CHECK_PERIOD_HAD_TOO_FEW_WEIGHINGS: (records, ids) => {
    const capa = capaOf(records, ids);
    capa.closed_utc = later(capa.closed_utc, 21);
    capa.effectiveness_check.period_end_utc = later(capa.effectiveness_check.period_end_utc, 21);
  },
  MEASURE_CANNOT_SHOW_RECURRENCE: (records, ids) =>
    (capaOf(records, ids).effectiveness_check.measure = "Number of weighings with a net quantity outside the tolerance, all operators and stations"),
  WEIGHING_OUTSIDE_TOLERANCE_WITHOUT_DEVIATION: (records, [weighing]) => records.deviations.push({ dispensing_id: weighing }),
};

prove("08-capa-effectiveness", solve, {
  "each departure stands on its own fact, and repairing that fact removes it alone": ({ records }, { findings }) => {
    for (const { code, record_ids: ids } of findings) {
      const repaired = structuredClone(records);
      repairs[code](repaired, ids);
      assert.deepEqual(review(repaired), findings.filter((finding) => finding.code !== code), code);
    }
  },

  "only one deviation is open, and the lot without a deviation was shipped": ({ records }) => {
    assert.equal(records.deviations.filter((d) => d.closed_utc === null).length, 1);
    const [missed, ...others] = weighings(records).filter((op) => op.outside && !op.deviation);
    assert.deepEqual(others, []);
    assert.notEqual(missed.lot.shipped_utc, null);
  },

  "the missing step fails everyone, at both stations, and nothing else is wrong with a weighing": ({ records }) => {
    const operations = weighings(records);
    const untared = operations.filter((op) => op.cause === "INSTRUCTION_INCOMPLETE");
    assert.ok(new Set(untared.map((op) => op.performed_by)).size >= 3);
    assert.equal(new Set(untared.map((op) => op.station_id)).size, 2);
    // Except where material was lost, both rooms saw the same content, and the container weight on file explains the rest.
    for (const op of operations.filter((o) => o.cause !== "MATERIAL_LOST_AFTER_WEIGHING"))
      assert.ok(near(op.blending_room_gross_kg, op.display_kg + (op.tare ? op.empty : 0)), op.dispensing_id);
    // A tare would have avoided the deviations of the missing step. The torn bags would still have been short.
    for (const op of operations.filter((o) => o.outside && !o.tare))
      assert.equal(near(op.error + op.empty, 0), op.cause === "INSTRUCTION_INCOMPLETE", op.dispensing_id);
  },

  "the text, times and corrections agree with the weights": ({ records }) => {
    const operations = weighings(records);
    for (const { deviation, ...op } of operations.filter((o) => o.deviation)) {
      const [, amount, direction, component] = deviation.description.match(/found ([\d.]+) kg too (much|little) ([a-z ]+)\./);
      assert.equal(Number(amount) * (direction === "much" ? 1 : -1), op.error, deviation.deviation_id);
      assert.equal(component, op.component.toLowerCase(), deviation.deviation_id);
      assert.equal(Number(deviation.correction.match(/^([\d.]+) kg/)[1]), Number(amount), deviation.deviation_id);
      assert.ok(op.time < at(deviation.opened_utc));
      if (op.lot.released_utc !== null) assert.ok(at(deviation.closed_utc) < at(op.lot.released_utc), deviation.deviation_id);
    }
    operations.forEach((op, i) => {
      assert.notEqual(op.performed_by, op.checked_by, op.dispensing_id);
      if (i > 0) assert.ok(operations[i - 1].dispensing_id < op.dispensing_id, "the numbers follow time");
      if (op.lot.released_utc !== null) assert.ok(op.time < at(op.lot.released_utc));
      if (op.lot.shipped_utc !== null) assert.ok(at(op.lot.released_utc) < at(op.lot.shipped_utc));
    });
    // Each component has its own container and target.
    const uses = new Set(operations.map((op) => `${op.component} ${op.container_type_id} ${op.target_net_kg}`));
    assert.deepEqual([...uses].sort(), ["Citric acid PAIL-S 25", "Lactose monohydrate DRUM-L 80", "Lactose monohydrate DRUM-M 40", "Magnesium stearate BAG-P 12"]);
    for (const capa of records.capas) {
      assert.ok(at(capa.action_completed_utc) <= at(capa.effectiveness_check.period_start_utc), capa.capa_id);
      const source = records.deviations.find((d) => d.deviation_id === capa.source_deviation_id);
      assert.ok(at(source.opened_utc) < at(capa.action_completed_utc), capa.capa_id);
    }
  },

  "every recorded result was true, but the faulty checks missed that the problem came back": ({ records }, { findings }) => {
    const operations = weighings(records);
    for (const { capa_id: id, closed_utc: closed, effectiveness_check: check } of records.capas) {
      const checked = during(check, operations);
      const failures = checked.filter((op) => op.outside);
      if (check.result === "0") assert.ok(!checked.some((op) => op.time < at(closed) && isCounted(check.measure, op)), id);
      else if (closed !== null) assert.ok([null, "100 %"].includes(check.result), id);
      const codes = findings.filter((f) => f.record_ids.includes(id)).map((f) => f.code);
      const missedIt = ["MEASURE_CANNOT_SHOW_RECURRENCE", "CAPA_CLOSED_BEFORE_CHECK_PERIOD_ENDED"].some((code) => codes.includes(code));
      if (missedIt) assert.ok(failures.some((op) => op.cause === "INSTRUCTION_INCOMPLETE"), id);
    }
  },
});
