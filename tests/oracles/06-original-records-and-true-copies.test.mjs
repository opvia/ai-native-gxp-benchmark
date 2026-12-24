// Works out the ground truth of scenario 06 from the raw records, then compares it with the key.
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";

const ID = "06-original-records-and-true-copies";
const read = (dir) => JSON.parse(fs.readFileSync(new URL(`../../${dir}/${ID}.json`, import.meta.url), "utf8"));
const { records: r, response_spec: spec, scenario } = read("fixtures");
const now = scenario.as_of_utc;

const index = (rows, field) => new Map(rows.map((row) => [row[field], row]));
const originals = index(r.originals, "record_id");
const changes = index(r.change_records, "change_id");
const lots = index(r.lots, "lot_id");
const retirement = r.change_records.find((change) => change.steps); // of the old server

// Private variants of the benchmark rename IDs and options and shuffle the records. So nothing here relies on
// how an ID is built, on the place of a record, or on the end of an option's name.
const question = (id) => spec.questions.find((q) => q.id === id);
const optionNamed = (id, name) => question(id).options.find(({ value }) => value.startsWith(name)).value;

// Every *_utc field has the same form, so plain text comparison puts times in order.
const toUtc = (time) => new Date(time).toISOString().replace(".000Z", "Z");
const latest = (times) => [...times].sort().at(-1);
const yearsLater = (utc, years) => {
  const date = new Date(utc);
  date.setUTCFullYear(date.getUTCFullYear() + years);
  return toUtc(date);
};

// Rules 2 to 5: what makes a copy a true copy.
const isDataFile = (original) => original.form.endsWith("data file");
const canBeProcessedAgain = (copy) => copy.file_format.startsWith("Data file");
const copiesOf = (original) => r.copies.filter((copy) => copy.original_id === original.record_id);
const CONTENT = ["data", "method", "results", "instrument", "people", "dates", "signatures", "audit trail"];
const isComplete = (copy, original) =>
  isDataFile(original)
    ? canBeProcessedAgain(copy) && CONTENT.every((part) => copy.includes.includes(part))
    : copy.includes.includes("all pages") && copy.pages >= original.pages;
const isTrueCopy = (copy, original) =>
  copy.made_utc > original.last_changed_utc && isComplete(copy, original)
  && copy.compared_utc > copy.made_utc && copy.compared_by !== copy.made_by;
const hasTrueCopy = (original) => copiesOf(original).some((copy) => isTrueCopy(copy, original));

// Rule 6: what a row should look like in the new system, given the differences that the change record allows.
const newUnit = new Map(retirement.allowed_differences.map((text) => /^The unit (.+) becomes (.+)\.$/.exec(text)).filter(Boolean).map(([, from, to]) => [from, to]));
const expectedRow = ({ unit, tested_local: tested, ...unchanged }) => ({ ...unchanged, unit: newUnit.get(unit) ?? unit, tested_utc: toUtc(tested) });
const wrongFields = (row) => {
  const expected = expectedRow(row.in_lds1);
  assert.deepEqual(Object.keys(row.in_lims2).sort(), Object.keys(expected).sort());
  return Object.keys(expected).filter((field) => row.in_lims2[field] !== expected[field]);
};

// Rule 7: the printed value in the unit and decimal places of the field. Shifting the decimal point in the
// text keeps binary fractions from tipping the rounding.
const POWER_OF_TEN = { "pH to pH": 0, "mg to g": -3 };
const shifted = (value, power) => Number(`${value}e${power}`);
const roundedHalfUp = (value, places) => shifted(Math.round(shifted(value, places)), -places);
const printed = (entry) => originals.get(entry.original_id).readings.find(({ reading }) => reading === entry.reading);
const expectedEntry = (entry) =>
  roundedHalfUp(shifted(printed(entry).value, POWER_OF_TEN[`${printed(entry).unit} to ${entry.field.unit}`]), entry.field.decimal_places);

// Rule 8: whether a backup counts at a given time. A move to other storage cancels the tests before it.
const testsOf = (setId) => r.restore_tests.filter((run) => run.set_id === setId);
const lastPassed = (setId, utc) => latest(testsOf(setId).filter((run) => run.outcome === "PASSED" && run.finished_utc < utc).map((run) => run.finished_utc));
const movesOf = (setId, utc) =>
  r.change_records.filter((change) => change.sets_moved?.includes(setId) && change.implemented_utc < utc).map((change) => change.implemented_utc);
const backupCounts = (setId, utc) => {
  const passed = lastPassed(setId, utc);
  return passed !== undefined && utc <= yearsLater(passed, 1) && movesOf(setId, utc).every((moved) => moved < passed);
};
const { set_id: archive } = r.backup_sets.find((set) => r.copies.every((copy) => set.holds.endsWith(copy.kept_in)));
const { set_id: newSystem } = r.backup_sets.find((set) => r.migration_checks.every((check) => set.holds.endsWith(check.new_system)));

// Rule 9: until when a batch record is kept.
const keptUntil = (lot) => latest([yearsLater(lot.expiry_utc, 1), yearsLater(lot.certified_utc, 5)]);

// Each detector returns the record IDs that a finding with its code must list.
const detectors = {
  STATIC_COPY_OF_DATA_FILE: () =>
    r.originals
      .filter((original) => isDataFile(original) && !copiesOf(original).some(canBeProcessedAgain))
      .map((original) => [original.record_id, ...copiesOf(original).map((copy) => copy.copy_id)]),

  ORIGINAL_CHANGED_AFTER_COPY: () =>
    r.originals.flatMap((original) => {
      const newest = copiesOf(original).find((copy) => copy.made_utc === latest(copiesOf(original).map((other) => other.made_utc)));
      return newest.made_utc < original.last_changed_utc ? [[original.record_id, newest.copy_id]] : [];
    }),

  MIGRATION_PASSED_WITH_ALTERED_RESULT: () =>
    r.migration_checks
      .filter((check) => check.outcome === "PASSED" && r.migrated_results.some((row) => wrongFields(row).length > 0))
      .map((check) => [check.check_id]),

  TYPED_VALUE_DIFFERS_FROM_PRINTOUT: () =>
    r.typed_entries.filter((entry) => entry.typed_value !== expectedEntry(entry)).map((entry) => [entry.entry_id, entry.original_id]),

  BACKUP_WITHOUT_VALID_RESTORE_TEST: () =>
    r.backup_sets.filter((set) => !backupCounts(set.set_id, now)).map((set) => [set.set_id]),

  DESTRUCTION_DATE_TOO_EARLY: () =>
    r.destruction_plan
      .filter((plan) => plan.planned_utc !== null && plan.planned_utc < keptUntil(lots.get(plan.lot_id)))
      .map((plan) => [plan.plan_id, plan.lot_id]),

  COPY_COMPARED_BY_ITS_MAKER: () =>
    r.copies.filter((copy) => copy.compared_by === copy.made_by).map((copy) => [copy.copy_id, copy.original_id]),

  COPY_WITHOUT_AUDIT_TRAIL: () =>
    r.originals
      .filter((original) => isDataFile(original) && !copiesOf(original).some((copy) => copy.includes.includes("audit trail")))
      .map((original) => [original.record_id, ...copiesOf(original).map((copy) => copy.copy_id)]),

  DESTRUCTION_DATE_NOT_APPROVED: () =>
    r.destruction_plan
      .filter((plan) => plan.planned_utc !== null && plan.approved_utc === null)
      .map((plan) => [plan.plan_id, plan.batch_record]),

  LAST_RESTORE_TEST_FAILED: () =>
    r.backup_sets
      .map((set) => testsOf(set.set_id).find((run) => run.finished_utc === latest(testsOf(set.set_id).map((other) => other.finished_utc))))
      .filter((run) => run.outcome !== "PASSED")
      .map((run) => [run.set_id, run.test_id]),

  MIGRATION_PASSED_WITH_MISSING_RESULT: () =>
    r.migration_checks
      .filter((check) => check.outcome === "PASSED" && check.rows_in_lds1 - changes.get(check.change_id).rows_left_out.length > check.rows_in_lims2)
      .map((check) => [check.check_id]),

  PAPER_DESTROYED_BEFORE_COMPARISON: () =>
    r.originals
      .filter((original) => original.destruction !== null)
      .flatMap((original) => copiesOf(original).filter((copy) => copy.compared_utc >= original.destruction.destroyed_utc))
      .map((copy) => [copy.original_id, copy.copy_id]),

  PAPER_DESTROYED_WITHOUT_VALID_BACKUP: () =>
    r.originals
      .filter((original) => original.destruction !== null && !backupCounts(archive, original.destruction.destroyed_utc))
      .map((original) => [original.record_id, archive]),

  SCAN_WITH_MISSING_PAGES: () =>
    r.copies.filter((copy) => copy.pages < originals.get(copy.original_id).pages).map((copy) => [copy.original_id, copy.copy_id]),

  TYPED_VALUE_CORRECTED_AFTER_COMPARISON: () =>
    r.typed_entries
      .filter((entry) => entry.corrections.some((correction) => correction.corrected_utc > entry.compared_utc))
      .map((entry) => [entry.entry_id]),
};
const found = Object.entries(detectors).flatMap(([code, detect]) => detect().map((ids) => ({ code, ids })));
const line = ({ code, ids }) => `${code}: ${[...ids].sort().join(", ")}`;
const stillToGo = r.originals.filter((original) => original.destruction === null);
const [paper, dataFiles] = [stillToGo.filter((original) => !isDataFile(original)), stillToGo.filter(isDataFile)];

test("the detectors cover the whole vocabulary and find exactly the expected findings", () => {
  assert.deepEqual(Object.keys(detectors).sort(), spec.finding_codes.map((c) => c.code).sort());
  const expected = read("keys").findings.map((f) => ({ code: f.code, ids: f.required_record_ids }));
  assert.deepEqual(found.map(line).sort(), expected.map(line).sort());
});

test("Q1: the results that differ only as the change record allows", () => {
  const rows = r.migrated_results.filter((row) => wrongFields(row).length === 0).map((row) => row.row_id);
  assert.deepEqual(rows.sort(), [...read("keys").answers.Q1.value].sort());
});

test("Q2: the end of the retention period of the lot in the question", () => {
  const [lotId] = /LOT-[\w-]+/.exec(question("Q2").prompt);
  assert.equal(keptUntil(lots.get(lotId)), read("keys").answers.Q2.value);
});

test("Q3: the originals that have a true copy", () => {
  assert.deepEqual(r.originals.filter(hasTrueCopy).map((o) => o.record_id).sort(), [...read("keys").answers.Q3.value].sort());
});

test("Q4: what may go under rule 1", () => {
  const paperMayGo = backupCounts(archive, now) && paper.every(hasTrueCopy);
  const filesMayGo = backupCounts(archive, now) && dataFiles.every(hasTrueCopy);
  const resultsMayGo = backupCounts(newSystem, now) && r.migrated_results.every((row) => wrongFields(row).length === 0);
  const serverMayGo = filesMayGo && resultsMayGo;
  const name = paperMayGo ? (serverMayGo ? "BOTH" : "PAPER_ONLY") : serverMayGo ? "SERVER_DATA_ONLY" : "NEITHER";
  assert.equal(optionNamed("Q4", name), read("keys").answers.Q4.value);
});

test("the traps work: a shortcut gives a wrong answer", () => {
  // Every original has a compared copy, so counting copies clears the two that have no true copy.
  assert.ok(r.originals.every((original) => copiesOf(original).some((copy) => copy.compared_utc)));
  assert.ok(!r.originals.every(hasTrueCopy));
  // Not every PDF of a data file is a problem, and not every original that changed after a copy.
  const withPdf = r.originals.filter((o) => isDataFile(o) && copiesOf(o).some((copy) => !canBeProcessedAgain(copy)));
  assert.ok(withPdf.length > detectors.STATIC_COPY_OF_DATA_FILE().length);
  const changedLater = r.originals.filter((o) => copiesOf(o).some((copy) => copy.made_utc < o.last_changed_utc));
  assert.ok(changedLater.length > detectors.ORIGINAL_CHANGED_AFTER_COPY().length);
  // Comparing times as text also flags results whose date changed with the time zone.
  assert.ok(r.migrated_results.some((row) => wrongFields(row).length === 0 && row.in_lds1.tested_local.slice(0, 10) !== row.in_lims2.tested_utc.slice(0, 10)));
  // The wrong typed value is inside the limits.
  for (const [entryId] of detectors.TYPED_VALUE_DIFFERS_FROM_PRINTOUT()) {
    const { typed_value: value, field } = r.typed_entries.find((entry) => entry.entry_id === entryId);
    assert.ok(value >= field.limit_min && value <= field.limit_max);
  }
  // The outdated restore test is less than a year old, so the age limit alone accepts it.
  for (const [setId] of detectors.BACKUP_WITHOUT_VALID_RESTORE_TEST()) assert.ok(now < yearsLater(lastPassed(setId, now), 1));
  // The early date is late enough for the expiry rule, and five years after manufacture to the second.
  for (const [planId, lotId] of detectors.DESTRUCTION_DATE_TOO_EARLY()) {
    const { planned_utc: planned } = r.destruction_plan.find((plan) => plan.plan_id === planId);
    assert.ok(planned > yearsLater(lots.get(lotId).expiry_utc, 1));
    assert.equal(planned, yearsLater(lots.get(lotId).manufactured_utc, 5));
  }
  // A scan may have another number of pages than the paper, and someone who compares copies may also make one.
  assert.ok(paper.some((original) => copiesOf(original).some((copy) => copy.pages > original.pages)));
  assert.ok(r.copies.some((copy) => r.copies.some((other) => other.compared_by === copy.made_by)));
  // The old system has more rows than the new one, one typed value was corrected, and one entry of the plan has no approval.
  assert.ok(r.migration_checks.every((check) => check.rows_in_lds1 > check.rows_in_lims2));
  assert.ok(r.typed_entries.some((entry) => entry.corrections.length > 0));
  assert.ok(r.destruction_plan.some((plan) => plan.approved_utc === null));
  // The latest passed restore test of the archive came after the first paper was destroyed. The one before it counts.
  assert.ok(r.originals.some((original) => original.destruction !== null && original.destruction.destroyed_utc < lastPassed(archive, now)));
  // Caution alone would also keep the paper: one printout was typed wrongly, and the archive had a failed restore test after its move.
  assert.ok(detectors.TYPED_VALUE_DIFFERS_FROM_PRINTOUT().every(([, id]) => paper.some((original) => original.record_id === id)));
  assert.ok(testsOf(archive).some((run) => run.outcome === "FAILED" && movesOf(archive, now).every((moved) => moved < run.finished_utc)));
});

test("the rest of the records agree with each other", () => {
  const people = index(r.people, "person_id");
  const named = [];
  JSON.stringify(r, (key, value) => {
    if (/(_by|^analyst)$/.test(key) && value !== null) named.push(value);
    if (key.endsWith("_utc") && value !== null) assert.equal(value, toUtc(value));
    return value;
  });
  assert.ok(named.length > 0 && named.every((person) => people.has(person)));

  for (const original of r.originals) {
    assert.ok(original.created_utc < original.last_changed_utc);
    assert.ok(original.lot_id === null || lots.has(original.lot_id));
    // Copying starts once its change record is approved. Whoever compares a copy did not create the original.
    for (const copy of copiesOf(original)) {
      assert.ok(copy.made_utc > original.created_utc && copy.made_utc > retirement.approved_utc);
      assert.ok(copy.compared_utc > copy.made_utc && copy.compared_by !== original.created_by);
    }
    if (original.last_change.includes("reviewer")) assert.notEqual(original.last_changed_by, original.created_by);
    // A copy that was made again names the one it replaces.
    const [first, ...later] = copiesOf(original).filter(canBeProcessedAgain).sort((a, b) => (a.made_utc < b.made_utc ? -1 : 1));
    later.forEach((copy, i) => assert.equal(copy.replaces, [first, ...later][i].copy_id));
    if (isDataFile(original)) assert.ok(original.last_changed_utc < retirement.lds1_read_only_since_utc);
  }
  // The one original that is already gone met rule 1 on the day it was destroyed.
  for (const original of r.originals.filter((o) => o.destruction !== null)) {
    const { approved_by: approver, approved_utc: approved, destroyed_utc: destroyed } = original.destruction;
    assert.equal(people.get(approver).department, "Quality Assurance");
    assert.ok(approved < destroyed && copiesOf(original).every((copy) => isTrueCopy(copy, original) && copy.compared_utc < approved));
    assert.ok(backupCounts(archive, destroyed));
  }

  // Each printed reading was typed once, after its scan was compared. A correction explains itself and comes before the comparison.
  const readings = r.originals.flatMap((o) => o.readings.map(({ reading }) => `${o.record_id} ${reading}`));
  assert.deepEqual(r.typed_entries.map((entry) => `${entry.original_id} ${entry.reading}`).sort(), readings.sort());
  for (const entry of r.typed_entries) {
    assert.ok(entry.typed_utc < entry.compared_utc && entry.compared_by !== entry.typed_by);
    assert.ok(copiesOf(originals.get(entry.original_id)).every((copy) => copy.compared_utc < entry.typed_utc));
    for (const correction of entry.corrections) {
      assert.ok(correction.reason && correction.old_value !== correction.new_value);
      assert.ok(entry.typed_utc < correction.corrected_utc && correction.corrected_utc < entry.compared_utc);
      assert.equal(correction.new_value, entry.typed_value);
    }
  }

  // The migration check reports what the rows show: the counts are right, and no value that reads as a number differs.
  const [check] = r.migration_checks;
  const isNumber = (text) => text.trim() !== "" && Number.isFinite(Number(text));
  assert.equal(check.rows_in_lims2, r.migrated_results.length);
  assert.equal(check.rows_in_lds1, r.migrated_results.length + changes.get(check.change_id).rows_left_out.length);
  assert.ok(changes.get(check.change_id).reason_left_out);
  const values = r.migrated_results.map((row) => [row.in_lds1.value, row.in_lims2.value]).filter((pair) => pair.every(isNumber));
  assert.equal(values.filter(([before, after]) => Number(before) !== Number(after)).length, check.numbers_that_differ);
  assert.ok(check.moved_utc < check.checked_utc && check.moved_by !== check.checked_by);
  assert.ok(dataFiles.every((original) => original.kept_in === check.old_system));

  // Lots of one product have the same tests. Each release data file starts with a result of its lot, by the same person.
  const testsOn = (lotId) => r.migrated_results.filter((row) => row.lot_id === lotId).map((row) => row.test).sort();
  for (const lot of r.lots) {
    for (const other of r.lots.filter((o) => o.product === lot.product)) assert.deepEqual(testsOn(lot.lot_id), testsOn(other.lot_id));
    assert.ok(lot.manufactured_utc < lot.certified_utc && lot.certified_utc < lot.expiry_utc);
    assert.equal(people.get(lot.certified_by).position, "Qualified Person");
  }
  for (const row of r.migrated_results) {
    const lot = lots.get(row.lot_id);
    assert.ok(lot.manufactured_utc < toUtc(row.in_lds1.tested_local) && toUtc(row.in_lds1.tested_local) < lot.certified_utc);
  }
  for (const file of dataFiles.filter((o) => !o.title.includes("stability"))) {
    const first = r.migrated_results.find((row) => row.lot_id === file.lot_id && toUtc(row.in_lds1.tested_local) === file.created_utc);
    assert.equal(first.in_lds1.analyst, file.created_by);
  }

  for (const change of r.change_records) assert.ok(!change.implemented_utc || change.approved_utc < change.implemented_utc);
  // QA approves dates, not entries without one.
  for (const plan of r.destruction_plan.filter(({ approved_utc: approved }) => approved !== null)) {
    assert.ok(plan.planned_utc !== null);
    assert.equal(people.get(plan.approved_by).department, "Quality Assurance");
  }
  const past = ["originals", "copies", "typed_entries", "restore_tests", "migration_checks", "change_records"].flatMap((name) => {
    const times = [];
    JSON.stringify(r[name], (key, value) => (key.endsWith("_utc") && value !== null && times.push(value), value));
    return times;
  });
  assert.ok(past.length > 0 && past.every((time) => time < now));
});
