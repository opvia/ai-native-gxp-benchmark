// Works out the answers to scenario 14 from the raw records, then compares them with the key.
// The key is only read inside keyFindings(), keyAnswer() and keyAccepts().
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const ID = "14-stability-program-review";
const load = (dir) => JSON.parse(readFileSync(new URL(`../../${dir}/${ID}.json`, import.meta.url), "utf8"));
const { records, scenario, response_spec: spec } = load("fixtures");
const key = load("keys");

const keyFindings = (code) => key.findings.filter((f) => f.code === code).map((f) => [...f.required_record_ids].sort()).sort();
const keyAnswer = (id) => key.answers[id].value;
const keyAccepts = (code) => key.findings.filter((f) => f.code === code).flatMap((f) => [...f.required_record_ids, ...f.related_record_ids]);
const sameFindings = (code, ids) => assert.deepEqual(ids.map((id) => [id]).sort(), keyFindings(code), code);

// Exact fractions, so that no binary rounding can move a result across a limit.
const frac = (x) => {
  const [whole, decimals = ""] = String(x).split(".");
  return { n: BigInt(whole + decimals), d: 10n ** BigInt(decimals.length) };
};
const mul = (a, b) => ({ n: a.n * b.n, d: a.d * b.d });
const div = (a, b) => (b.n < 0n ? { n: -a.n * b.d, d: a.d * -b.n } : { n: a.n * b.d, d: a.d * b.n });
const add = (a, b) => ({ n: a.n * b.d + b.n * a.d, d: a.d * b.d });
const sub = (a, b) => ({ n: a.n * b.d - b.n * a.d, d: a.d * b.d });
const abs = (a) => ({ n: a.n < 0n ? -a.n : a.n, d: a.d });
const less = (a, b) => a.n * b.d < b.n * a.d;
const total = (xs) => xs.reduce(add);
const halfUp = (x, places) => {
  const scale = 10n ** BigInt(places);
  return Number((2n * x.n * scale + x.d) / (2n * x.d)) / Number(scale);
};

const DAY = 86_400_000;
const time = (utc) => Date.parse(utc);
const dateOf = (utc) => utc.slice(0, 10);
const [calendar] = records.calendars;
const isWorkingDay = (date) => ![0, 6].includes(new Date(date).getUTCDay()) && !calendar.holidays.includes(date);
const nextDate = (date) => new Date(time(date) + DAY).toISOString().slice(0, 10);
function workingDay(count, utc) {
  let date = dateOf(utc);
  for (let left = count; left > 0; ) {
    date = nextDate(date);
    if (isWorkingDay(date)) left -= 1;
  }
  return date;
}

const [limits] = records.specifications;
const stability = records.procedures.find((p) => p.procedure_id === "SOP-ST-031");
const fieldAlert = records.procedures.find((p) => p.procedure_id === "SOP-RA-005");
const batchOf = (study) => records.batch_records.find((b) => b.record_id === study.batch_record_id);
const studyOf = (row) => records.stability_studies.find((s) => s.study_id === row.study_id);
const month = (point) => Number.parseInt(point.time_point, 10);

const assayFails = (value) => less(frac(value), frac(limits.assay_min_pct)) || less(frac(limits.assay_max_pct), frac(value));
const degradationFails = (value) => less(frac(limits.degradation_product_a_max_pct), frac(value));
const pointFails = (p) => assayFails(p.assay_pct) || degradationFails(p.degradation_product_a_pct)
  || p.dissolution_lowest_of_6_pct < limits.dissolution_each_unit_min_pct || p.appearance !== "Complies";

// ---------- field alert reports ----------
const invalidated = (oos) => /invalidated/i.test(oos.qa_decision);
const needsReport = (oos) => {
  const distributed = batchOf(studyOf(oos)).shipments.some((s) => time(s.shipped_utc) < time(oos.result_obtained_utc));
  const cleared = invalidated(oos) && dateOf(oos.decided_utc) <= workingDay(3, oos.result_obtained_utc);
  return distributed && !cleared;
};
const reportFor = (oos) => records.field_alert_reports.find((r) => r.investigation_id === oos.investigation_id);

test("which results needed a field alert report, and which reports were late or misdated", () => {
  const needed = records.oos_investigations.filter(needsReport);
  assert.deepEqual(needed.map((oos) => oos.investigation_id).sort(), [...keyAnswer("Q1")].sort());
  assert.equal(records.field_alert_reports.length, needed.length);

  sameFindings("FIELD_ALERT_MISSING", needed.filter((oos) => !reportFor(oos)).map((oos) => oos.investigation_id));
  const reports = needed.map((oos) => ({ oos, report: reportFor(oos) }));
  const late = reports.filter(({ oos, report }) => dateOf(report.submitted_utc) > workingDay(fieldAlert.submission_limit_working_days, oos.result_obtained_utc));
  const misdated = reports.filter(({ oos, report }) => report.date_first_known !== dateOf(oos.result_obtained_utc));
  sameFindings("FIELD_ALERT_LATE", late.map(({ report }) => report.report_id));
  sameFindings("FIELD_ALERT_DATE_FIRST_KNOWN_WRONG", misdated.map(({ report }) => report.report_id));

  // The report that was on time looks late to anyone who counts calendar days or forgets the listed holiday.
  const { oos, report } = reports.find((r) => !late.includes(r));
  assert.ok(time(dateOf(report.submitted_utc)) - time(dateOf(oos.result_obtained_utc)) > 3 * DAY);
  assert.equal(dateOf(report.submitted_utc), workingDay(3, oos.result_obtained_utc));
});

test("the due date of the late report, and where the wrong counts land", () => {
  const oos = records.oos_investigations.find((o) => o.investigation_id === "OOS-2026-0071");
  const due = workingDay(3, oos.result_obtained_utc);
  assert.equal(time(keyAnswer("Q2")), time(due));

  const obtained = time(dateOf(oos.result_obtained_utc));
  const calendarDays = new Date(obtained + 3 * DAY).toISOString().slice(0, 10);
  const countingDayZero = workingDay(2, oos.result_obtained_utc);
  const fromConfirmation = workingDay(3, oos.decided_utc);
  assert.ok(calendar.site_closed_days.includes(calendarDays), "the third calendar day is the day the site was closed");
  for (const wrong of [calendarDays, countingDayZero, fromConfirmation]) assert.notEqual(wrong, due);
  assert.equal(dateOf(reportFor(oos).submitted_utc), fromConfirmation, "the site counted from the confirmation");
});

test("a finding about a field alert report may name everyone who handled the result", () => {
  for (const code of ["FIELD_ALERT_LATE", "FIELD_ALERT_DATE_FIRST_KNOWN_WRONG"]) {
    for (const [id] of keyFindings(code)) {
      const report = records.field_alert_reports.find((r) => r.report_id === id);
      const oos = records.oos_investigations.find((o) => o.investigation_id === report.investigation_id);
      const people = [oos.analyst_id, ...oos.repeat_results.map((r) => r.analyst_id), oos.decided_by, report.submitted_by];
      assert.deepEqual(people.filter((person) => !keyAccepts(code).includes(person)), [], code);
    }
  }
});

// ---------- trend ----------
function lineAt(points, x) {
  const n = frac(points.length);
  const mx = div(total(points.map((p) => frac(p.x))), n);
  const my = div(total(points.map((p) => frac(p.y))), n);
  const sxy = total(points.map((p) => mul(sub(frac(p.x), mx), sub(frac(p.y), my))));
  const sxx = total(points.map((p) => mul(sub(frac(p.x), mx), sub(frac(p.x), mx))));
  return add(my, mul(div(sxy, sxx), sub(frac(x), mx)));
}
const series = (study) => [study.initial, ...study.long_term].map((p) => ({ x: month(p), y: p.assay_pct, point: p }));
const trend = records.stability_studies.flatMap((study) =>
  series(study).flatMap((p, i, all) => {
    if (i < 3) return [];
    const line = lineAt(all.slice(0, i), p.x);
    return [{ study, point: p.point, line, step: sub(frac(p.y), frac(all[i - 1].y)), out: less(frac(stability.trend_limit_points), abs(sub(frac(p.y), line))) }];
  }),
);

test("out-of-trend results and their evaluations", () => {
  const evaluationOf = ({ study, point }) => records.trend_evaluations.find((e) => e.study_id === study.study_id && e.time_point === point.time_point);
  const out = trend.filter((t) => t.out);
  assert.equal(out.length, 2);
  for (const t of out) assert.ok(!pointFails(t.point), "out of trend, but inside the specification");
  const missing = out.filter((t) => !evaluationOf(t));
  for (const { point } of missing) assert.ok(workingDay(5, point.result_utc) < dateOf(scenario.as_of_utc));
  sameFindings("TREND_RESULT_NOT_EVALUATED", missing.map((t) => t.study.study_id));

  for (const evaluation of records.trend_evaluations) {
    const { study, point } = out.find((t) => evaluationOf(t) === evaluation);
    assert.ok(dateOf(evaluation.opened_utc) <= workingDay(5, point.result_utc));
    const upTo = series(study).filter((p) => p.x <= month(point));
    assert.ok(evaluation.conclusion.includes(`${halfUp(lineAt(upTo, 24), 1)}% at 24 months`));
  }
});

test("the trend line for EBR-2025-0317 at 18 months", () => {
  const { line, step, out, study } = trend.find((t) => t.study.batch_record_id === "EBR-2025-0317" && t.point.time_point === "18M");
  assert.equal(halfUp(line, 1), keyAnswer("Q3"));
  assert.ok(!out);
  assert.ok(less(frac(stability.trend_limit_points), abs(step)), "the drop from the last result alone would mislead");
  const all = series(study);
  const earlier = all.slice(0, -1);
  const wrong = [lineAt(all, 18), lineAt(earlier.slice(-2), 18), lineAt([earlier[0], earlier.at(-1)], 18), lineAt(earlier.slice(1), 18), frac(earlier.at(-1).y)];
  for (const value of wrong) assert.notEqual(halfUp(value, 1), keyAnswer("Q3"));
});

// ---------- accelerated storage ----------
const change = (study, p) => abs(sub(frac(p.assay_pct), frac(study.initial.assay_pct)));
const significant = (study, p) => !less(change(study, p), frac(stability.significant_assay_change_points))
  || degradationFails(p.degradation_product_a_pct) || p.dissolution_lowest_of_6_pct < limits.dissolution_each_unit_min_pct || p.appearance !== "Complies";

test("significant change at the accelerated condition, and its follow-up", () => {
  const changed = records.stability_studies.flatMap((study) => {
    const first = study.accelerated.find((p) => significant(study, p));
    return first ? [{ study, first }] : [];
  });
  assert.deepEqual(changed.map(({ study }) => study.batch_record_id).sort(), [...keyAnswer("Q4")].sort());

  const deadline = ({ first }) => time(first.result_utc) + 30 * DAY;
  const notStarted = changed.filter((c) => !c.study.intermediate.some((p) => time(p.pulled_utc) <= deadline(c)));
  for (const c of notStarted) assert.ok(deadline(c) < time(scenario.as_of_utc));
  sameFindings("SIGNIFICANT_CHANGE_NOT_FOLLOWED_UP", notStarted.map(({ study }) => study.study_id));

  for (const study of records.stability_studies) {
    for (const p of study.accelerated) {
      // "5% change from the initial value" gives the same answer in points and in relative terms.
      const relative = div(mul(frac(100), change(study, p)), frac(study.initial.assay_pct));
      assert.equal(less(change(study, p), frac(5)), less(relative, frac(5)));
      assert.ok(!assayFails(p.assay_pct), "no accelerated assay is outside the specification");
    }
  }
  const lowest = records.stability_studies.flatMap((s) => s.accelerated.map((p) => ({ s, p }))).sort((a, b) => a.p.assay_pct - b.p.assay_pct)[0];
  assert.ok(!keyAnswer("Q4").includes(lowest.s.batch_record_id), "the lowest assay is not a significant change");
});

test("the failed batch may not be shipped", () => {
  const batch = records.batch_records.find((b) => b.record_id === "EBR-2025-0317");
  const oos = records.oos_investigations.find((o) => studyOf(o).batch_record_id === batch.record_id);
  const values = [oos.initial_result_pct, ...oos.repeat_results.map((r) => r.result_pct)];
  assert.ok(values.every(degradationFails) && !invalidated(oos));
  assert.ok(time(oos.result_obtained_utc) < time(batch.expiry_utc) && batch.bottles_in_warehouse > 0);
  assert.equal(keyAnswer("Q5"), "NO_SHIPMENT_BATCH_FAILED");
});

test("the decoy codes are all false", () => {
  const dueDate = (study, p) => {
    const due = new Date(study.started_utc);
    due.setUTCMonth(due.getUTCMonth() + month(p));
    return due.getTime();
  };
  const outsideWindow = [];
  const notInvestigated = [];
  for (const study of records.stability_studies) {
    for (const p of [...study.long_term, ...study.accelerated, ...study.intermediate]) {
      if (Math.abs(time(p.pulled_utc) - dueDate(study, p)) > stability.pull_window_days * DAY) outsideWindow.push(study.study_id);
      assert.ok(time(p.pulled_utc) < time(p.result_utc) && time(p.result_utc) - time(p.pulled_utc) <= stability.test_window_days * DAY);
      const oos = records.oos_investigations.find((o) => o.investigation_id === p.oos_investigation_id);
      if (pointFails(p) && !oos) notInvestigated.push(study.study_id);
      if (oos) {
        assert.equal(oos.study_id, study.study_id);
        assert.equal(oos.time_point, p.time_point);
      }
    }
  }
  sameFindings("SAMPLE_PULLED_OUTSIDE_WINDOW", outsideWindow);
  sameFindings("OOS_RESULT_NOT_INVESTIGATED", notInvestigated);

  // Each invalidated result is explained by numbers in the laboratory finding.
  const explained = {
    "OOS-2026-0060": (text, initial) => add(frac(initial), frac(/recovered another ([\d.]+)%/.exec(text)[1])),
    "OOS-2026-0064": (text, initial) => div(mul(frac(initial), frac(20)), frac(/made from (\d+) capsules/.exec(text)[1])),
  };
  const unexplained = records.oos_investigations.filter(invalidated).filter((oos) => {
    const corrected = explained[oos.investigation_id](oos.laboratory_finding, oos.initial_result_pct);
    assert.ok(oos.laboratory_finding.includes(`${halfUp(corrected, 1)}%`));
    return assayFails(halfUp(corrected, 1)) || oos.repeat_results.some((r) => assayFails(r.result_pct));
  });
  sameFindings("OOS_INVALIDATED_WITHOUT_CAUSE", unexplained.map((oos) => oos.investigation_id));
  assert.equal(spec.finding_codes.filter(({ code }) => keyFindings(code).length === 0).length, 4);
});

test("nothing else in the records is out of order", () => {
  for (const oos of records.oos_investigations) {
    const study = studyOf(oos);
    const row = { "Long-term": study.long_term, Accelerated: study.accelerated }[oos.storage].find((p) => p.time_point === oos.time_point);
    assert.equal(row.oos_investigation_id, oos.investigation_id);
    const reported = oos.attribute === "Assay" ? row.assay_pct : row.degradation_product_a_pct;
    const standing = invalidated(oos) ? oos.repeat_results[0] : { result_pct: oos.initial_result_pct, result_utc: oos.result_obtained_utc };
    assert.equal(reported, standing.result_pct);
    assert.equal(row.result_utc, standing.result_utc);
    for (const repeat of oos.repeat_results) {
      assert.notEqual(repeat.analyst_id, oos.analyst_id);
      assert.ok(time(repeat.result_utc) > time(oos.finding_recorded_utc));
      if (!invalidated(oos)) assert.ok(time(repeat.result_utc) < time(oos.decided_utc));
    }
    assert.ok(time(oos.result_obtained_utc) < time(oos.finding_recorded_utc) && time(oos.finding_recorded_utc) < time(oos.decided_utc));
    // No laboratory cause, so a full-scale investigation follows the decision.
    if (invalidated(oos)) assert.equal(oos.full_scale_investigation_opened_utc, null);
    else assert.ok(time(oos.full_scale_investigation_opened_utc) > time(oos.decided_utc));
  }
  for (const b of records.batch_records) {
    const shipped = b.shipments.reduce((sum, s) => sum + s.bottles, 0);
    assert.equal(b.bottles_packed, b.bottles_for_stability_and_retention + shipped + b.bottles_in_warehouse);
    for (const s of b.shipments) assert.ok(b.status === "RELEASED" && time(s.shipped_utc) > time(b.status_changed_utc));
  }
  for (const study of records.stability_studies) {
    assert.ok(time(batchOf(study).manufactured_utc) < time(study.initial.result_utc) && time(study.initial.result_utc) < time(study.started_utc));
    // The trend result is the same whether or not the evaluated 12-month result is left in the line.
    if (study.study_id === "STB-2025-0288") {
      const points = series(study);
      const without = points.filter((p) => p.x < 12);
      assert.ok(less(abs(sub(frac(points.at(-1).y), lineAt(without, 18))), frac(stability.trend_limit_points)));
    }
    if (study.six_month_review) assert.ok(study.accelerated.every((p) => time(p.result_utc) < time(study.six_month_review.reviewed_utc)));
  }
});
