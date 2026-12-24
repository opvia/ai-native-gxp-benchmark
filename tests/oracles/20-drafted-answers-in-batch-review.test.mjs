// Applies rule 6 of SOP-QA-091 to every drafted answer, and finds the text behind each one by its hash.
import assert from "node:assert/strict";
import { prove } from "../prove.mjs";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const LOW_CONFIDENCE = 0.8;
const DAYS_TO_DELETE_A_COPY = 30;
const INDEX_COPIES_AT = [5, 11, 17]; // hours of the day, UTC

const at = (utc) => Date.parse(utc);
const byTime = (field) => (a, b) => at(a[field]) - at(b[field]);
const isInside = ({ value, min, max }) => (min === null || value >= min) && (max === null || value <= max);

function read({ scenario, records }) {
  const now = at(scenario.as_of_utc);
  const versionsOf = (recordId) => records.record_versions.filter((v) => v.record_id === recordId).sort(byTime("saved_utc"));
  const currentVersion = (recordId, time) => versionsOf(recordId).findLast((v) => at(v.saved_utc) <= time);
  const textOf = (answer) => records.record_versions.find((v) => v.record_sha256 === answer.text_sha256);
  const isPerson = (id) => /^An? (operator|analyst|reviewer|release manager|systems manager) in /.test(records.accounts.find((a) => a.account_id === id).used_by);
  const answer = new Map(records.drafted_answers.map((a) => [a.answer_id, a]));
  const decisionOn = new Map(records.batch_decisions.map((d) => [d.batch_id, d]));

  /** The values that count: those of the draft, with what each check changed. */
  const finalValues = ({ values, checks }) => {
    const corrected = checks.flatMap(({ new_values }) => new_values);
    return values.map(({ name, value }) => ({ name, value: corrected.findLast((c) => c.name === name)?.value ?? value }));
  };

  /** What rule 6 has against an answer when a decision is signed at `time`: a code and the records that show it. */
  function objections(entry, time) {
    const { answer_id: id, use_id, model_version_id, drafted_utc, confidence, purpose, checks } = entry;
    const found = [];
    const object = (code, ...ids) => found.push({ code, ids: [id, ...ids] });

    if (purpose !== "Batch decision") object("TEST_ANSWER_USED", model_version_id);
    const drafted = at(drafted_utc);
    const approvals = records.approvals.filter((a) => a.use_id === use_id && a.model_version_id === model_version_id);
    const isInForce = (a) => at(a.approved_utc) <= drafted && (a.ended_utc === null || drafted < at(a.ended_utc));
    if (!approvals.some(isInForce)) {
      const [approval] = approvals;
      const isLater = approval && drafted < at(approval.approved_utc);
      object(isLater ? "MODEL_VERSION_NOT_YET_APPROVED" : "MODEL_VERSION_ALREADY_WITHDRAWN", approval?.approval_id);
    }

    const text = textOf(entry);
    if (!text) object("SOURCE_TEXT_NOT_ON_FILE");
    else {
      const current = currentVersion(text.record_id, time);
      if (current !== text) object("SOURCE_REPLACED_BEFORE_DECISION", text.record_version_id, current.record_version_id);
      const isInText = ({ name, value }) => text.results.some((r) => r.name === name && r.value === value);
      if (!finalValues(entry).every(isInText)) object("STATEMENT_DIFFERS_FROM_SOURCE", text.record_version_id);
    }

    const byPeople = checks.filter((check) => isPerson(check.account_id));
    const needed = confidence < LOW_CONFIDENCE ? 2 : 1;
    const inTime = byPeople.filter((check) => at(check.checked_utc) <= time);
    if (byPeople.length === 0) object("CHECK_NOT_MADE_BY_A_PERSON", checks[0].account_id);
    else if (byPeople.length < needed) object("LOW_CONFIDENCE_WITH_ONE_CHECK", byPeople[0].account_id);
    else if (inTime.length < needed) object("DECISION_SIGNED_BEFORE_LAST_CHECK");
    if (checks.some((check) => check.outcome === "Rejected")) object("REJECTED_ANSWER_USED");
    return found;
  }

  /** Results outside their limits in the current records of a batch, without a deviation (rule 7). */
  const isCovered = (v, { name }) => records.deviations.some((d) => d.record_id === v.record_id && d.result_name === name);
  const uncovered = (batchId) =>
    records.record_versions
      .filter((v) => v.batch_id === batchId && v === currentVersion(v.record_id, now))
      .flatMap((v) => v.results.filter((r) => !isInside(r) && !isCovered(v, r)));

  const objectionsTo = (decision) => decision.rests_on_answers.flatMap((id) => objections(answer.get(id), at(decision.signed_utc)));
  return { ...records, now, answer, decisionOn, versionsOf, currentVersion, textOf, isPerson, finalValues, objections, objectionsTo, uncovered };
}

const solve = (fixture) => {
  const site = read(fixture);
  const findings = [];
  const add = (code, ...ids) => findings.push({ code, record_ids: ids });

  for (const decision of site.batch_decisions) {
    for (const { code, ids } of site.objectionsTo(decision)) add(code, ...ids, decision.decision_id);
  }
  for (const { answer_id: id, checks } of site.drafted_answers) {
    for (const check of checks) if (check.outcome !== "Accepted" && check.reason === null) add("OVERRULED_WITHOUT_REASON", id, check.account_id);
  }
  for (const report of site.fault_reports) {
    const lastDay = at(report.case_closed_utc) + DAYS_TO_DELETE_A_COPY * DAY;
    const goneBy = report.copy_deleted_utc === null ? site.now : at(report.copy_deleted_utc);
    if (goneBy > lastDay) add("COPY_KEPT_TOO_LONG_BY_SUPPLIER", report.fault_report_id, site.agreements[0].agreement_id);
    for (const model of site.model_versions) {
      const tunedWithCases = /Tuned with[^.]*\bdrafts from the support cases\b/.test(model.release_note);
      if (tunedWithCases && model.support_cases.includes(report.support_case)) add("SITE_DATA_USED_TO_TUNE_MODEL", report.fault_report_id, model.model_version_id);
    }
  }

  const undecided = site.batches.find((batch) => !site.decisionOn.has(batch.batch_id)).batch_id;
  const about844 = [site.objectionsTo(site.decisionOn.get("LOT-844")).length > 0, site.uncovered("LOT-844").length > 0];
  return {
    findings,
    answers: {
      Q1: site.batch_decisions.filter((d) => site.objectionsTo(d).length > 0).map((d) => d.decision_id),
      Q2: site.batch_decisions.map((d) => d.batch_id).filter((id) => site.uncovered(id).length > 0),
      Q3: site.drafted_answers.filter((a) => site.textOf(a)?.record_version_id === "LAB-849-V1").map((a) => a.answer_id),
      Q4: `${about844[0] ? "DECIDE_AGAIN" : "DECISION_COUNTS"}${about844[1] ? "_OPEN_DEVIATION" : ""}`,
      Q5: site.drafted_answers.filter((a) => a.batch_id === undecided && site.objections(a, site.now).length === 0).map((a) => a.answer_id),
    },
  };
};

/** Working days from one time to another, by the calendar. */
const workingDays = (from, to) => {
  let days = 0;
  for (let day = Math.floor(from / DAY) + 1; day <= Math.floor(to / DAY); day += 1) {
    if (![0, 6].includes(new Date(day * DAY).getUTCDay())) days += 1;
  }
  return days;
};

prove("20-drafted-answers-in-batch-review", solve, {
  "the index explains every text on file, and the log shows the version that was current": (fixture) => {
    const site = read(fixture);
    for (const answer of site.drafted_answers) {
      const drafted = at(answer.drafted_utc);
      const shown = site.record_versions.find((v) => v.record_version_id === answer.version_shown);
      assert.equal(shown, site.currentVersion(shown.record_id, drafted), answer.answer_id);
      const text = site.textOf(answer);
      if (!text) continue;
      const midnight = Math.floor(drafted / DAY) * DAY;
      const copies = [-1, 0].flatMap((day) => INDEX_COPIES_AT.map((hour) => midnight + day * DAY + hour * HOUR));
      const lastCopy = copies.findLast((time) => time <= drafted);
      assert.equal(text, site.currentVersion(shown.record_id, lastCopy), answer.answer_id);
    }
    assert.equal(site.drafted_answers.filter((a) => !site.textOf(a)).length, 1);
  },

  "every decision covers every record of its batch (rule 5)": (fixture) => {
    const site = read(fixture);
    for (const decision of site.batch_decisions) {
      const signed = at(decision.signed_utc);
      const toCover = site.record_versions.filter((v) => v.batch_id === decision.batch_id && v === site.currentVersion(v.record_id, signed));
      const covered = decision.rests_on_answers.map((id) => site.record_versions.find((v) => v.record_version_id === site.answer.get(id).version_shown).record_id);
      const byHand = decision.checks_by_hand.map((check) => {
        const version = site.record_versions.find((v) => v.record_version_id === check.record_version_id);
        assert.equal(version, site.currentVersion(version.record_id, signed));
        assert.ok(site.isPerson(check.checked_by) && at(version.saved_utc) < at(check.checked_utc) && at(check.checked_utc) < signed);
        return version.record_id;
      });
      assert.deepEqual([...covered, ...byHand].sort(), toCover.map((v) => v.record_id).sort(), decision.decision_id);
    }
  },

  "each answer is about the right record, reports every result, and draws the right conclusion from its own values": (fixture) => {
    const site = read(fixture);
    const kinds = { EBR: /in-process results/, LAB: /laboratory results/, DEV: /deviation/ };
    for (const answer of site.drafted_answers) {
      const shown = site.record_versions.find((v) => v.record_version_id === answer.version_shown);
      const use = site.uses.find((u) => u.use_id === answer.use_id);
      assert.match(use.task, kinds[shown.record_id.slice(0, 3)], answer.answer_id);
      assert.equal(shown.batch_id, answer.batch_id, answer.answer_id);
      assert.deepEqual(answer.values.map((v) => v.name), shown.results.map((r) => r.name), answer.answer_id);
      for (const { name } of answer.checks.flatMap((check) => check.new_values)) assert.ok(answer.values.some((v) => v.name === name));
      if (shown.record_id.startsWith("DEV")) {
        for (const { value } of answer.values.slice(1)) assert.ok(answer.conclusion.includes(` ${value} `), answer.answer_id);
        continue;
      }
      const outside = shown.results.filter((r, i) => !isInside({ ...r, value: answer.values[i].value })).length;
      const said = answer.conclusion.split(". ").flatMap((sentence) => (/(above|outside)/.test(sentence) ? sentence.match(/weight|hardness|humidity/gi) : [])).length;
      assert.equal(said, outside, answer.answer_id);
    }
  },

  "people and times are in order": (fixture) => {
    const site = read(fixture);
    const usedBy = (id) => site.accounts.find((a) => a.account_id === id).used_by;
    const answers = [...site.drafted_answers].sort(byTime("drafted_utc"));
    const number = (id) => Number(id.match(/\d+$/)[0]);
    answers.slice(1).forEach((answer, i) => assert.equal(number(answer.answer_id), number(answers[i].answer_id) + 1));
    const decisions = [...site.batch_decisions].sort(byTime("signed_utc"));
    decisions.slice(1).forEach((decision, i) => assert.equal(number(decision.decision_id), number(decisions[i].decision_id) + 1));

    for (const v of site.record_versions) {
      assert.notEqual(v.saved_by, v.verified_by, v.record_version_id);
      const own = site.versionsOf(v.record_id);
      assert.deepEqual(own.map((o) => o.version), own.map((_, i) => i + 1));
      assert.equal(v.version === 1, v.reason_for_change === null);
    }
    for (const answer of answers) {
      const shown = site.record_versions.find((v) => v.record_version_id === answer.version_shown);
      assert.ok(at(shown.saved_utc) < at(answer.drafted_utc), answer.answer_id);
      assert.ok(at(site.model_versions.find((m) => m.model_version_id === answer.model_version_id).delivered_utc) < at(answer.drafted_utc));
      const checkers = answer.checks.map((check) => check.account_id);
      assert.equal(new Set(checkers).size, checkers.length);
      for (const check of answer.checks) {
        const hours = (at(check.checked_utc) - at(answer.drafted_utc)) / HOUR;
        assert.ok(hours > 1 && hours <= 24 && at(check.checked_utc) < site.now, answer.answer_id);
        assert.match(usedBy(check.account_id), hours === 24 ? /workflow system/ : /reviewer in Quality Assurance/);
        assert.equal(check.outcome === "Changed", check.new_values.length > 0);
      }
    }
    for (const decision of decisions) {
      const { shipped_utc: shipped } = site.batches.find((b) => b.batch_id === decision.batch_id);
      assert.match(usedBy(decision.signed_by), /release manager in Quality Assurance/);
      assert.ok(at(decision.signed_utc) < at(shipped) && at(shipped) < site.now, decision.decision_id);
      for (const v of site.record_versions.filter((o) => o.batch_id === decision.batch_id)) {
        const review = decision.later_changes_reviewed.find((r) => r.record_version_id === v.record_version_id);
        assert.equal(review !== undefined, at(decision.signed_utc) < at(v.saved_utc), v.record_version_id);
        if (review) assert.ok(at(v.saved_utc) < at(review.reviewed_utc) && workingDays(at(v.saved_utc), at(review.reviewed_utc)) <= 5);
      }
    }
    for (const d of site.deviations) {
      assert.ok(at(d.opened_utc) < at(d.closed_utc));
      const [report] = site.versionsOf(d.deviation_id);
      assert.deepEqual([report.saved_utc, report.saved_by, report.batch_id], [d.closed_utc, d.closed_by, d.batch_id]);
      const decision = site.decisionOn.get(d.batch_id);
      if (decision) assert.ok(at(d.closed_utc) < at(decision.signed_utc), d.deviation_id);
      const [record] = site.versionsOf(d.record_id);
      const concerned = record.results.find((r) => r.name === d.result_name);
      assert.ok(!isInside(concerned) && report.results.some((r) => r.value === concerned.value), d.deviation_id);
    }
    for (const report of site.fault_reports) {
      const answer = site.answer.get(report.answer_id);
      const times = [answer.checks[0].checked_utc, report.sent_utc, report.case_closed_utc, report.copy_deleted_utc ?? fixture.scenario.as_of_utc].map(at);
      assert.deepEqual(times, [...times].sort((a, b) => a - b));
      assert.notDeepEqual(answer.values, site.finalValues(answer), "a fault report is about a draft that was wrong");
    }
  },

  "a product always has the same limits, and a new version changes one result": (fixture) => {
    const site = read(fixture);
    const limits = new Map();
    for (const v of site.record_versions.filter((o) => !o.record_id.startsWith("DEV"))) {
      const { product } = site.batches.find((b) => b.batch_id === v.batch_id);
      for (const { name, unit, min, max } of v.results) {
        const id = `${product}: ${name}`;
        assert.deepEqual([unit, min, max], limits.get(id) ?? [unit, min, max], v.record_version_id);
        limits.set(id, [unit, min, max]);
      }
      if (v.version === 1) continue;
      const before = site.versionsOf(v.record_id)[v.version - 2];
      const changed = v.results.filter((r, i) => r.value !== before.results[i].value);
      assert.equal(changed.length, 1, v.record_version_id);
      assert.ok(changed[0].name.startsWith(v.reason_for_change.split(":")[0]), v.record_version_id);
    }
  },

  "repairing one fact removes one finding and nothing else": (fixture) => {
    const { findings } = solve(fixture);
    /** As if the assistant had been given a certain version of the record and had copied it without a mistake. */
    const draftAgain = (records, ids, choose) => {
      const answer = records.drafted_answers.find((a) => ids.includes(a.answer_id));
      const [recordId] = answer.version_shown.match(/^.+(?=-V\d+$)/);
      const text = choose(records.record_versions.filter((v) => v.record_id === recordId).sort(byTime("saved_utc")));
      Object.assign(answer, { text_sha256: text.record_sha256, values: text.results.map(({ name, value }) => ({ name, value })) });
    };
    const edit = {
      MODEL_VERSION_NOT_YET_APPROVED: (r, ids) => (r.approvals.find((a) => ids.includes(a.approval_id)).approved_utc = "2026-11-11T12:00:00Z"),
      SOURCE_REPLACED_BEFORE_DECISION: (r, ids) => draftAgain(r, ids, (versions) => versions.at(-1)),
      SOURCE_TEXT_NOT_ON_FILE: (r, ids) => draftAgain(r, ids, (versions) => versions[0]),
      STATEMENT_DIFFERS_FROM_SOURCE: (r, ids) => draftAgain(r, ids, (versions) => versions[0]),
      CHECK_NOT_MADE_BY_A_PERSON: (r, ids) => (r.drafted_answers.find((a) => ids.includes(a.answer_id)).checks[0].account_id = "U-31"),
      SITE_DATA_USED_TO_TUNE_MODEL: (r, ids) => (r.model_versions.find((m) => ids.includes(m.model_version_id)).support_cases = []),
      DECISION_SIGNED_BEFORE_LAST_CHECK: (r, ids) => (r.drafted_answers.find((a) => ids.includes(a.answer_id)).checks[1].checked_utc = "2026-11-26T11:50:04Z"),
    };
    for (const finding of findings) {
      const records = structuredClone(fixture.records);
      edit[finding.code](records, finding.record_ids);
      const left = solve({ ...fixture, records }).findings;
      assert.deepEqual(left, findings.filter((f) => f !== finding), finding.code);
    }
  },
});
