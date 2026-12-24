// Works out, for every item, until when it could be used before each of its tasks, and holds the log, the
// releases and the recorded due dates against that. The rules are those of SOP-MNT-007 in the fixture.
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { prove } from "../prove.mjs";

const DAY = 24 * 3_600_000;
const at = (utc) => Date.parse(utc);
const endOfDay = (time) => at(`${new Date(time).toISOString().slice(0, 10)}T23:59:59Z`);
const by = (field) => (a, b) => at(a[field]) - at(b[field]);

/** What the procedure says. A check below swaps single rules for the mistakes that reviewers make. */
const RULES = {
  // 2.2 Class P counts from the due date, class M from the day of the calibration.
  nextDue: (item, due, task) => (item.class === "P" ? due : endOfDay(at(task.performed_utc))) + item.interval_days * DAY,
  // 2.3
  graceDays: (item) => (item.class === "P" ? 14 : 0),
  // 2.4
  isValid: (extension) => at(extension.approved_utc) <= at(extension.original_due_utc) && extendedBy(extension) <= 30 * DAY,
  // 3.1
  covers: (deviation, use) => deviation.log_entry_id === use.log_entry_id,
};
const extendedBy = (extension) => at(extension.extended_due_utc) - at(extension.original_due_utc);

/**
 * The tasks of an item in order of time, each with its true due date and the end of the allowed period
 * before it. The last entry has no task yet: it is the one still to come.
 */
function periodsOf(item, records, rules) {
  const tasks = records.work_orders.filter((task) => task.equipment_id === item.equipment_id).sort(by("performed_utc"));
  const dueDates = [at(tasks[0].due_utc)]; // the task gives the first one
  for (const task of tasks) dueDates.push(rules.nextDue(item, dueDates.at(-1), task));
  return dueDates.map((due, i) => {
    const extension = records.extensions.find((e) => e.work_order_id === tasks[i]?.work_order_id && rules.isValid(e));
    return { task: tasks[i], due, end: (extension ? at(extension.extended_due_utc) : due) + rules.graceDays(item) * DAY };
  });
}

function review({ records, scenario }, rules = RULES) {
  const now = at(scenario.as_of_utc);
  const findings = [];
  const add = (code, ...ids) => findings.push({ code, record_ids: ids });
  const items = records.equipment.map((item) => ({ ...item, periods: periodsOf(item, records, rules) }));
  const itemOf = (use) => items.find((item) => item.equipment_id === use.equipment_id);
  const shipped = new Set(records.shipments.map((shipment) => shipment.batch_record_id));

  const uses = [...records.use_log].sort(by("start_utc"));
  const lateUses = uses.filter((use) => {
    const period = itemOf(use).periods.find(({ task }) => !task || at(use.start_utc) < at(task.performed_utc));
    return at(use.end_utc) > period.end;
  });
  const deviationOf = (use) => records.deviations.find((deviation) => rules.covers(deviation, use));
  /** 3.1 A lot waits as long as one of its late uses has no closed deviation. */
  const waits = (batch, time) =>
    lateUses.some((use) => use.batch_record_id === batch.record_id && !(at(deviationOf(use)?.closed_utc) <= time));

  for (const use of lateUses) if (!deviationOf(use)) add("UNREPORTED_USE_AFTER_ALLOWED_PERIOD", use.log_entry_id, use.batch_record_id);
  for (const batch of records.batch_records) {
    if (batch.released_utc && waits(batch, at(batch.released_utc))) add("LOT_RELEASED_WITHOUT_CLOSED_DEVIATION", batch.record_id);
  }
  for (const extension of records.extensions) {
    const task = records.work_orders.find((work) => work.work_order_id === extension.work_order_id);
    const isLate = at(extension.approved_utc) > at(extension.original_due_utc);
    if (isLate) add("EXTENSION_APPROVED_AFTER_DUE_DATE", extension.extension_id);
    if (extendedBy(extension) > 30 * DAY) add("EXTENSION_LONGER_THAN_ALLOWED", extension.extension_id);
    if (!isLate && at(task.performed_utc) > at(extension.extended_due_utc)) add("TASK_DONE_AFTER_EXTENDED_DUE_DATE", extension.extension_id);
  }
  for (const { equipment_id: id, periods } of items) {
    if (periods.some(({ task }, i) => task && at(task.next_due_utc) !== periods[i + 1].due)) add("WRONG_NEXT_DUE_DATE_RECORDED", id);
    const own = uses.filter((use) => use.equipment_id === id);
    for (const [i, use] of own.entries()) {
      if (i > 0 && at(use.start_utc) < at(own[i - 1].end_utc)) add("TWO_LOTS_ON_ONE_ITEM_AT_ONCE", own[i - 1].log_entry_id, use.log_entry_id);
      const next = periods.find(({ task }) => task && at(task.performed_utc) > at(use.start_utc))?.task;
      if (next && !["WITHIN_LIMITS", "NO_FAULT_FOUND"].includes(next.as_found)) add("ITEM_FAILED_TASK_AFTER_USE", use.log_entry_id, next.work_order_id);
    }
  }

  const wasOverdue = ({ periods }) => periods.some(({ task, end }) => (task ? at(task.performed_utc) : now) > end);
  const stillToCome = items.filter((item) => item.class === "P").map(({ periods }) => periods.at(-1).due);
  return {
    findings,
    answers: {
      Q1: lateUses.map((use) => use.log_entry_id),
      Q2: items.filter((item) => item.class === "M" && wasOverdue(item)).map((item) => item.equipment_id),
      Q3: records.batch_records.filter((batch) => !shipped.has(batch.record_id) && waits(batch, now)).map((batch) => batch.record_id),
      Q4: `${new Date(Math.min(...stillToCome)).toISOString().slice(0, 19)}Z`,
    },
  };
}

prove("18-equipment-log-review", (fixture) => review(fixture), {
  "the procedure gives the numbers that the oracle uses": ({ records }) => {
    const textOf = (section) => records.procedures[0].sections.find((each) => each.section === section).text;
    assert.match(textOf("2.1"), /in time until 23:59:59 UTC on the due date/);
    assert.match(textOf("2.3"), /For class P that is 23:59:59 UTC on the 14th day after the due date\. For class M it is the end of the due date\./);
    assert.match(textOf("2.4"), /by up to 30 days\./);
  },

  "a reviewer who skips a rule goes wrong wherever the records test it": (fixture, right) => {
    const { records } = fixture;
    const goesWrong = (mistake) => !isDeepStrictEqual(review(fixture, { ...RULES, ...mistake }), right);
    assert.ok(goesWrong({ graceDays: () => 14 }), "14 days for measuring instruments too");
    assert.ok(goesWrong({ graceDays: () => 0 }), "no days for process equipment");
    assert.ok(goesWrong({ nextDue: (item, due, task) => at(task.next_due_utc) }), "trust in the recorded due dates");
    assert.ok(goesWrong({ nextDue: (item, due) => due + item.interval_days * DAY }), "a fixed schedule for every item");

    if (!records.extensions.every(RULES.isValid)) assert.ok(goesWrong({ isValid: () => true }), "trust in every extension that QA approved");
    const lateUses = records.use_log.filter((use) => right.answers.Q1.includes(use.log_entry_id));
    const itemOf = (deviation) => records.use_log.find((use) => RULES.covers(deviation, use)).equipment_id;
    const mistakes = {
      "one deviation for everything about a lot": (deviation, use) => deviation.batch_record_id === use.batch_record_id,
      "one deviation for everything about an item": (deviation, use) => itemOf(deviation) === use.equipment_id,
    };
    const countCovered = (covers) => lateUses.filter((use) => records.deviations.some((deviation) => covers(deviation, use))).length;
    for (const [name, covers] of Object.entries(mistakes)) {
      if (countCovered(covers) > countCovered(RULES.covers)) assert.ok(goesWrong({ covers }), name);
    }
  },

  "the register is right that every item is in date today": ({ records, scenario }) => {
    for (const item of records.equipment) {
      assert.equal(item.status, "IN_DATE");
      assert.ok(periodsOf(item, records, RULES).at(-1).due > at(scenario.as_of_utc), item.equipment_id);
    }
  },

  "one item of class P has due dates counted from the day of the work, so the register gives another answer to Q4": ({ records }, { findings, answers }) => {
    const wrong = findings.filter(({ code }) => code === "WRONG_NEXT_DUE_DATE_RECORDED").flatMap(({ record_ids: ids }) => ids);
    assert.equal(wrong.length, 1);
    const [item] = records.equipment.filter((each) => each.equipment_id === wrong[0]);
    assert.equal(item.class, "P");
    for (const { task } of periodsOf(item, records, RULES)) {
      if (task) assert.equal(at(task.next_due_utc), endOfDay(at(task.performed_utc)) + item.interval_days * DAY);
    }
    const recorded = records.equipment.filter((each) => each.class === "P").map((each) => at(each.next_due_utc));
    assert.notEqual(Math.min(...recorded), at(answers.Q4));
  },

  "one instrument was overdue but not used in that time": ({ records }, { answers }) => {
    const lateItems = records.use_log.filter((use) => answers.Q1.includes(use.log_entry_id)).map((use) => use.equipment_id);
    assert.equal(answers.Q2.filter((id) => !lateItems.includes(id)).length, 1);
  },

  "each record carries on from the one before it": ({ records, scenario }) => {
    const now = at(scenario.as_of_utc);
    for (const item of records.equipment) {
      const tasks = periodsOf(item, records, RULES).flatMap(({ task }) => task ?? []);
      tasks.forEach((task, i) => {
        assert.equal(task.task, item.task);
        assert.notEqual(task.performed_by, task.checked_by);
        assert.ok(at(task.performed_utc) < now);
        if (i > 0) assert.equal(task.due_utc, tasks[i - 1].next_due_utc);
      });
      assert.equal(item.next_due_utc, tasks.at(-1).next_due_utc);
      for (const use of records.use_log.filter((each) => each.equipment_id === item.equipment_id)) {
        for (const task of tasks) assert.ok(at(task.performed_utc) < at(use.start_utc) || at(use.end_utc) < at(task.performed_utc), use.log_entry_id);
      }
    }
    for (const extension of records.extensions) {
      const task = records.work_orders.find((work) => work.work_order_id === extension.work_order_id);
      assert.equal(task.equipment_id, extension.equipment_id);
      assert.equal(task.due_utc, extension.original_due_utc);
      assert.ok(at(extension.requested_utc) < at(extension.original_due_utc) && at(extension.requested_utc) < at(extension.approved_utc));
      assert.notEqual(extension.requested_by, extension.approved_by);
    }
    assert.equal(new Set(records.extensions.map((extension) => extension.work_order_id)).size, records.extensions.length);
  },

  "the log, the deviations, the releases and the shipments are in order": ({ records, scenario }, { answers }) => {
    const now = at(scenario.as_of_utc);
    const uses = [...records.use_log].sort(by("start_utc"));
    const ids = uses.map((use) => use.log_entry_id);
    assert.deepEqual(ids, [...ids].sort(), "the numbers of the log follow time");
    for (const use of uses) assert.ok(at(use.start_utc) < at(use.end_utc) && at(use.end_utc) < now, use.log_entry_id);
    for (const deviation of records.deviations) {
      const batch = records.batch_records.find((each) => each.record_id === deviation.batch_record_id);
      const use = uses.find((each) => RULES.covers(deviation, each));
      assert.equal(use.batch_record_id, batch.record_id);
      assert.ok(at(use.end_utc) < at(deviation.opened_utc));
      // The title says so if, and only if, the use was late.
      assert.equal(/after its calibration due date/.test(deviation.title), answers.Q1.includes(use.log_entry_id), deviation.deviation_id);
      if (deviation.closed_utc === null) assert.deepEqual([deviation.outcome, deviation.closed_by, batch.released_utc], [null, null, null]);
      else assert.ok(at(deviation.opened_utc) < at(deviation.closed_utc) && at(deviation.closed_utc) < at(batch.released_utc));
    }
    for (const batch of records.batch_records) {
      const own = uses.filter((use) => use.batch_record_id === batch.record_id);
      assert.ok(own.length > 0, batch.record_id);
      assert.equal(batch.status === "RELEASED", batch.released_utc !== null && batch.released_by !== null);
      if (batch.released_utc) assert.ok(at(own.at(-1).end_utc) < at(batch.released_utc) && at(batch.released_utc) < now, batch.record_id);
      const [shipment, ...others] = records.shipments.filter((each) => each.batch_record_id === batch.record_id);
      assert.deepEqual(others, []);
      if (shipment) assert.ok(at(batch.released_utc) < at(shipment.shipped_utc) && at(shipment.shipped_utc) < now, batch.record_id);
    }
  },
});
