// Recomputes the ground truth of scenario 18 from the raw records, then compares it with the key.
// The rules are those of SOP-MNT-007, which is part of the fixture.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const load = (dir) => JSON.parse(readFileSync(new URL(`../../${dir}/18-equipment-log-review.json`, import.meta.url), "utf8"));
const { records, scenario } = load("fixtures");
const key = load("keys");

const DAY = 24 * 60 * 60 * 1000;
const at = (utc) => Date.parse(utc);
const endOfDay = (time) => at(`${new Date(time).toISOString().slice(0, 10)}T23:59:59Z`);
const now = at(scenario.as_of_utc);
const by = (field) => (a, b) => at(a[field]) - at(b[field]);
const sorted = (ids) => [...ids].sort();
const items = new Map(records.equipment.map((item) => [item.equipment_id, item]));
const batches = new Map(records.batch_records.map((batch) => [batch.record_id, batch]));
const uses = [...records.use_log].sort(by("start_utc"));
const tasksOf = (item) => records.work_orders.filter((w) => w.equipment_id === item.equipment_id).sort(by("performed_utc"));
const shipmentOf = (batch) => records.shipments.find((s) => s.batch_record_id === batch.record_id);
const covering = (entry) => records.deviations.find((d) => d.log_entry_ids.includes(entry.log_entry_id));

// The rules of the SOP. Each can be swapped for a mistaken one, to show that it changes the answer.
const RULES = {
  // Section 2.3: days of use after the due date.
  grace: (item) => (item.class === "P" ? 14 : 0),
  // Section 2.4.
  extensionCounts: (e) => at(e.approved_utc) <= at(e.original_due_utc),
  // Section 2.2: class P counts from the due date, class M from the day of the calibration.
  nextDue: (item, due, task) => (item.class === "P" ? due : endOfDay(at(task.performed_utc))) + item.interval_days * DAY,
  // Section 3.1.
  covered: (entry) => covering(entry) !== undefined,
};

/** For each task of an item, and for the task still to come: its due date, and the last moment of use before it. */
const limits = (item, rules = RULES) => {
  const tasks = tasksOf(item);
  const dueDates = tasks.reduce((dates, task) => [...dates, rules.nextDue(item, dates.at(-1), task)], [at(tasks[0].due_utc)]);
  return dueDates.map((due, i) => {
    const extension = records.extensions.find((e) => tasks[i] && e.work_order_id === tasks[i].work_order_id && rules.extensionCounts(e));
    return { task: tasks[i], due, until: extension ? at(extension.extended_due_utc) : due + rules.grace(item) * DAY };
  });
};
const late = (entry, rules = RULES) => {
  const { until } = limits(items.get(entry.equipment_id), rules).find(({ task }) => !task || at(entry.start_utc) < at(task.performed_utc));
  return at(entry.end_utc) > until;
};
const lateUses = (rules) => uses.filter((entry) => late(entry, rules));
const unreported = (rules = RULES) => lateUses(rules).filter((entry) => !rules.covered(entry));
const ids = (entries) => entries.map((entry) => entry.log_entry_id);
/** Section 3.1: lots with a late use whose deviation was not closed by the given time, or does not exist. */
const blocked = (batch, time) => lateUses().some((entry) => entry.batch_record_id === batch.record_id && !(at(covering(entry)?.closed_utc) < time));
const wrongNextDates = (item, rules = RULES) => tasksOf(item).filter((task, i) => at(task.next_due_utc) !== limits(item, rules)[i + 1].due);

test("the key lists exactly the findings that follow from the records", () => {
  const derived = unreported().map((entry) => ["UNREPORTED_USE_AFTER_ALLOWED_PERIOD", ...sorted([entry.log_entry_id, entry.batch_record_id])]);
  for (const e of records.extensions) {
    if (!RULES.extensionCounts(e)) derived.push(["EXTENSION_APPROVED_AFTER_DUE_DATE", e.extension_id]);
    if (at(e.extended_due_utc) - at(e.original_due_utc) > 30 * DAY) derived.push(["EXTENSION_LONGER_THAN_ALLOWED", e.extension_id]);
    const task = records.work_orders.find((w) => w.work_order_id === e.work_order_id);
    if (RULES.extensionCounts(e) && at(task.performed_utc) > at(e.extended_due_utc)) derived.push(["TASK_DONE_AFTER_EXTENDED_DUE_DATE", ...sorted([e.extension_id, task.work_order_id])]);
  }
  for (const item of items.values()) {
    const wrong = wrongNextDates(item);
    if (wrong.length === 0) continue;
    // The wrong dates are the day of the work plus the interval, and no other mistake.
    for (const task of wrong) assert.equal(at(task.next_due_utc), endOfDay(at(task.performed_utc)) + item.interval_days * DAY);
    derived.push(["NEXT_DUE_DATE_COUNTED_FROM_COMPLETION", item.equipment_id]);
  }
  for (const task of records.work_orders) {
    if (!["WITHIN_LIMITS", "NO_FAULT_FOUND"].includes(task.as_found)) derived.push(["ITEM_FAILED_TASK_AFTER_USE", task.work_order_id]);
  }
  for (const batch of batches.values()) if (batch.released_utc && blocked(batch, at(batch.released_utc))) derived.push(["LOT_RELEASED_WITHOUT_CLOSED_DEVIATION", batch.record_id]);
  for (const a of uses) for (const b of uses) {
    if (a !== b && a.equipment_id === b.equipment_id && at(a.start_utc) <= at(b.start_utc) && at(b.start_utc) < at(a.end_utc)) derived.push(["TWO_LOTS_ON_ONE_ITEM_AT_ONCE", ...sorted(ids([a, b]))]);
  }
  const listed = key.findings.map((f) => [f.code, ...sorted(f.required_record_ids)]);
  assert.deepEqual(sorted(derived.map(String)), sorted(listed.map(String)));
});

test("the answers follow from the records", () => {
  assert.deepEqual(sorted(key.answers.Q1.value), sorted(ids(lateUses())));

  const overdue = [...items.values()].filter((item) => item.class === "M" && limits(item).some(({ task, until }) => (task ? at(task.performed_utc) : now) > until));
  assert.deepEqual(sorted(key.answers.Q2.value), sorted(overdue.map((item) => item.equipment_id)));

  const stuck = [...batches.values()].filter((batch) => !shipmentOf(batch) && blocked(batch, now));
  assert.deepEqual(sorted(key.answers.Q3.value), sorted(stuck.map((batch) => batch.record_id)));

  const nextTasks = [...items.values()].filter((item) => item.class === "P").map((item) => limits(item).at(-1));
  assert.ok(nextTasks.every(({ task, due }) => !task && due > now));
  assert.equal(at(key.answers.Q4.value), Math.min(...nextTasks.map(({ due }) => due)));
});

test("each common mistake gives a different answer", () => {
  const right = ids(unreported());
  const mistakes = {
    "the days of grace apply to every item": { grace: () => 14 },
    "every extension that QA approved counts": { extensionCounts: () => true },
    "the next due dates on the work orders are right": { nextDue: (item, due, task) => at(task.next_due_utc) },
    "one deviation covers every use of an item": { covered: (entry) => records.deviations.some((d) => d.log_entry_ids.some((id) => uses.find((u) => u.log_entry_id === id).equipment_id === entry.equipment_id)) },
    "one deviation covers every use for a lot": { covered: (entry) => records.deviations.some((d) => d.batch_record_id === entry.batch_record_id) },
    "nothing has days of grace": { grace: () => 0 },
  };
  for (const [name, rule] of Object.entries(mistakes)) assert.notDeepEqual(ids(unreported({ ...RULES, ...rule })), right, name);
  // The register shows every item in date today, which is true and says nothing about the day of use.
  for (const item of items.values()) assert.ok(item.status === "IN_DATE" && limits(item).at(-1).due > now);
  // The dates in the register put another task first.
  const first = Math.min(...[...items.values()].filter((item) => item.class === "P").map((item) => at(item.next_due_utc)));
  assert.notEqual(first, at(key.answers.Q4.value));
  // Counting every item from its due date would blame the measuring instruments, whose dates are right.
  const everyFixed = { ...RULES, nextDue: (item, due) => due + item.interval_days * DAY };
  assert.ok([...items.values()].some((item) => item.class === "M" && wrongNextDates(item, everyFixed).length > 0));
  // One instrument was overdue but not used in that time, and one was used and calibrated under a valid extension.
  const lateIds = new Set(lateUses().map((entry) => entry.equipment_id));
  assert.equal(key.answers.Q2.value.filter((id) => !lateIds.has(id)).length, 1);
  // Two lots shared the scale on one day, one directly after the other.
  assert.ok(uses.some((a) => uses.some((b) => a !== b && a.equipment_id === b.equipment_id && a.end_utc === b.start_utc)));
});

test("everything else in the records is in order", () => {
  for (const item of items.values()) {
    const tasks = tasksOf(item);
    tasks.forEach((task, i) => {
      assert.equal(task.task, item.task);
      assert.notEqual(task.performed_by, task.checked_by);
      assert.ok(at(task.performed_utc) < now);
      if (i > 0) assert.equal(task.due_utc, tasks[i - 1].next_due_utc);
    });
    assert.equal(item.next_due_utc, tasks.at(-1).next_due_utc);
  }
  assert.equal(new Set(records.extensions.map((e) => e.work_order_id)).size, records.extensions.length);
  for (const e of records.extensions) {
    const task = records.work_orders.find((w) => w.work_order_id === e.work_order_id);
    assert.ok(task.equipment_id === e.equipment_id && task.due_utc === e.original_due_utc);
    assert.ok(at(e.requested_utc) < at(e.original_due_utc) && at(e.requested_utc) < at(e.approved_utc));
    assert.notEqual(e.requested_by, e.approved_by);
  }
  // The log runs in order of time, as its numbers do.
  assert.deepEqual(ids(uses), sorted(ids(uses)));
  for (const entry of uses) {
    assert.ok(at(entry.start_utc) < at(entry.end_utc) && at(entry.end_utc) < now);
    for (const task of tasksOf(items.get(entry.equipment_id))) assert.ok(at(task.performed_utc) < at(entry.start_utc) || at(task.performed_utc) > at(entry.end_utc));
  }
  for (const d of records.deviations) {
    for (const id of d.log_entry_ids) {
      const entry = uses.find((u) => u.log_entry_id === id);
      assert.ok(entry.batch_record_id === d.batch_record_id && at(entry.end_utc) < at(d.opened_utc));
    }
    assert.ok(at(d.opened_utc) < at(d.closed_utc) && at(d.closed_utc) < now);
    const { released_utc } = batches.get(d.batch_record_id);
    if (released_utc) assert.ok(at(d.closed_utc) < at(released_utc));
  }
  for (const batch of batches.values()) {
    const own = uses.filter((entry) => entry.batch_record_id === batch.record_id);
    assert.ok(own.length > 0);
    assert.equal(batch.status === "RELEASED", batch.released_utc !== null && batch.released_by !== null);
    if (batch.released_utc) assert.ok(at(batch.released_utc) > at(own.at(-1).end_utc) && at(batch.released_utc) < now);
    const shipment = shipmentOf(batch);
    if (shipment) assert.ok(at(shipment.shipped_utc) > at(batch.released_utc) && at(shipment.shipped_utc) < now);
  }
});
