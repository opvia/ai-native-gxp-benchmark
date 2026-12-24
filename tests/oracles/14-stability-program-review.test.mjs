// Works out scenario 14 from its records: working days, trend lines, significant changes, and what is left of each OOS result.
import assert from "node:assert/strict";
import { prove } from "../prove.mjs";

const ASKED = { oos: "OOS-2026-0071", batch: "EBR-2025-0317" }; // what the questions are about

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
const gap = (a, b) => abs(sub(frac(a), frac(b)));
const halfUp = (x, places) => {
  const scale = 10n ** BigInt(places);
  return Number((2n * x.n * scale + x.d) / (2n * x.d)) / Number(scale);
};

const DAY = 86_400_000;
const time = (utc) => Date.parse(utc);
const dateOf = (utc) => utc.slice(0, 10);
const plusDays = (date, days) => new Date(time(date) + days * DAY).toISOString().slice(0, 10);
const index = (rows, field) => new Map(rows.map((row) => [row[field], row]));
const month = (point) => Number.parseInt(point.time_point, 10);
const inTime = (points) => [...points].sort((a, b) => month(a) - month(b));

/** The least-squares line through `points`, at month `x`. */
function lineAt(points, x) {
  const mean = (values) => div(values.reduce(add), frac(points.length));
  const [mx, my] = [mean(points.map((p) => frac(p.x))), mean(points.map((p) => frac(p.y)))];
  const sum = (term) => points.map((p) => term(sub(frac(p.x), mx), sub(frac(p.y), my))).reduce(add);
  return add(my, mul(div(sum((dx, dy) => mul(dx, dy)), sum((dx) => mul(dx, dx))), sub(frac(x), mx)));
}

/** The records joined together, and what the specification and the two procedures make of them. */
function program({ records, scenario }) {
  const [limits] = records.specifications;
  const [calendar] = records.calendars;
  const stability = records.procedures.find((p) => p.trend_limit_points !== undefined);
  const { submission_limit_working_days: reportLimit } = records.procedures.find((p) => p.submission_limit_working_days !== undefined);
  const studies = index(records.stability_studies, "study_id");
  const batches = index(records.batch_records, "record_id");
  const investigations = index(records.oos_investigations, "investigation_id");
  const batchOf = ({ study_id: id }) => batches.get(studies.get(id).batch_record_id);
  const hasPassed = (utc) => time(utc) < time(scenario.as_of_utc);

  /** The date of working day `count`. Day 0 is the date of `utc`. */
  const workingDay = (count, utc, daysOff = calendar.holidays) => {
    let date = dateOf(utc);
    for (let left = count; left > 0; ) {
      date = plusDays(date, 1);
      if (![0, 6].includes(new Date(date).getUTCDay()) && !daysOff.includes(date)) left -= 1;
    }
    return date;
  };

  const failsAssay = (pct) => pct < limits.assay_min_pct || pct > limits.assay_max_pct;
  const failsDegradation = (pct) => pct > limits.degradation_product_a_max_pct;
  const failsOther = (point) => point.dissolution_lowest_of_6_pct < limits.dissolution_each_unit_min_pct || point.appearance !== "Complies";
  const fails = (point) => failsAssay(point.assay_pct) || failsDegradation(point.degradation_product_a_pct) || failsOther(point);

  // OOS investigations
  const isAssay = (oos) => oos.attribute === "Assay";
  const isInvalidated = (oos) => oos.qa_decision.includes("invalidated");
  /** The initial result without the error that the laboratory describes, or null if it describes none. */
  const corrected = (oos) => {
    const { initial_result_pct: initial, laboratory_finding: finding } = oos;
    const missed = /recovered another ([\d.]+)%/.exec(finding);
    const mixedUp = /(\d+) capsules, not (\d+)/.exec(finding) ?? /(\d+) mL flask, not (\d+) mL/.exec(finding);
    if (!missed && !mixedUp) return null;
    const right = missed ? add(frac(initial), frac(missed[1])) : div(mul(frac(initial), frac(mixedUp[2])), frac(mixedUp[1]));
    return halfUp(right, isAssay(oos) ? 1 : 2);
  };
  const isExplained = (oos) => {
    const isOutside = isAssay(oos) ? failsAssay : failsDegradation;
    const values = [corrected(oos), ...oos.repeat_results.map((repeat) => repeat.result_pct)];
    return values[0] !== null && !values.some(isOutside);
  };

  // Field alert reports
  const dueDate = (oos) => workingDay(reportLimit, oos.result_obtained_utc);
  const needsReport = (oos) => {
    const wasDistributed = batchOf(oos).shipments.some((shipment) => time(shipment.shipped_utc) < time(oos.result_obtained_utc));
    return wasDistributed && !(isInvalidated(oos) && dateOf(oos.decided_utc) <= dueDate(oos));
  };

  // Trend of the long-term assay
  const series = (study) => [study.initial, ...inTime(study.long_term)].map((point) => ({ x: month(point), y: point.assay_pct, point }));
  const trend = records.stability_studies.flatMap((study) =>
    series(study).flatMap(({ x, y, point }, at, all) => {
      if (at < 3) return []; // from the fourth result on
      const line = lineAt(all.slice(0, at), x);
      return [{ study, point, line, step: gap(y, all[at - 1].y), isOut: less(frac(stability.trend_limit_points), abs(sub(frac(y), line))) }];
    })
  );
  const evaluationOf = ({ study, point }) =>
    records.trend_evaluations.find((evaluation) => evaluation.study_id === study.study_id && evaluation.time_point === point.time_point);

  // Accelerated storage
  const changeOf = (study, point) => gap(point.assay_pct, study.initial.assay_pct);
  const isSignificant = (study, point) =>
    !less(changeOf(study, point), frac(stability.significant_assay_change_points)) || failsDegradation(point.degradation_product_a_pct) || failsOther(point);
  const significant = records.stability_studies.flatMap((study) => {
    const first = inTime(study.accelerated).find((point) => isSignificant(study, point));
    return first ? [{ study, first }] : [];
  });

  return {
    limits, calendar, stability, studies, investigations, batchOf, hasPassed, workingDay, fails, failsAssay, isAssay, isInvalidated,
    corrected, isExplained, dueDate, needsReport, series, trend, evaluationOf, changeOf, significant,
  };
}

function review(fixture) {
  const { records } = fixture;
  const site = program(fixture);
  const found = [];
  const report = (code, id) => found.push({ code, record_ids: [id] });

  for (const oos of records.oos_investigations) {
    const { investigation_id: id } = oos;
    if (site.needsReport(oos) && !records.field_alert_reports.some((alert) => alert.investigation_id === id)) report("FIELD_ALERT_MISSING", id);
    if (site.isInvalidated(oos) && !site.isExplained(oos)) report("OOS_INVALIDATED_WITHOUT_CAUSE", id);
  }
  for (const { report_id: id, investigation_id: oosId, date_first_known: firstKnown, submitted_utc: submitted } of records.field_alert_reports) {
    const oos = site.investigations.get(oosId);
    if (dateOf(submitted) > site.dueDate(oos)) report("FIELD_ALERT_LATE", id);
    if (firstKnown !== dateOf(oos.result_obtained_utc)) report("FIELD_ALERT_DATE_FIRST_KNOWN_WRONG", id);
  }

  for (const result of site.trend.filter((t) => t.isOut && !site.evaluationOf(t))) {
    if (site.hasPassed(site.workingDay(5, result.point.result_utc))) report("TREND_RESULT_NOT_EVALUATED", result.study.study_id);
  }
  for (const { study, first } of site.significant) {
    const deadline = time(first.result_utc) + 30 * DAY;
    const isFollowedUp = study.intermediate.some((point) => time(point.pulled_utc) <= deadline);
    if (!isFollowedUp && site.hasPassed(new Date(deadline).toISOString())) report("SIGNIFICANT_CHANGE_NOT_FOLLOWED_UP", study.study_id);
  }
  for (const study of records.stability_studies) {
    for (const point of [...study.long_term, ...study.accelerated, ...study.intermediate]) {
      const due = new Date(study.started_utc);
      due.setUTCMonth(due.getUTCMonth() + month(point));
      if (Math.abs(time(point.pulled_utc) - due.getTime()) > site.stability.pull_window_days * DAY) report("SAMPLE_PULLED_OUTSIDE_WINDOW", study.study_id);
      if (site.fails(point) && !site.investigations.has(point.oos_investigation_id)) report("OOS_RESULT_NOT_INVESTIGATED", study.study_id);
    }
  }
  return found;
}

/** A batch has failed if a result that stands is outside the specification. */
function decide(fixture) {
  const site = program(fixture);
  const study = fixture.records.stability_studies.find((s) => s.batch_record_id === ASKED.batch);
  if (study.long_term.some(site.fails)) return "NO_SHIPMENT_BATCH_FAILED";
  return site.isExplained(site.investigations.get(ASKED.oos)) ? "SHIP_RESULT_INVALIDATED" : undefined;
}

const askedTrend = ({ trend }) => trend.find((t) => t.study.batch_record_id === ASKED.batch && t.point.time_point === "18M");

const solve = (fixture) => {
  const site = program(fixture);
  return {
    findings: review(fixture),
    answers: {
      Q1: fixture.records.oos_investigations.filter(site.needsReport).map((oos) => oos.investigation_id),
      Q2: `${site.dueDate(site.investigations.get(ASKED.oos))}T00:00:00Z`,
      Q3: halfUp(askedTrend(site).line, 1),
      Q4: site.significant.map(({ study }) => study.batch_record_id),
      Q5: decide(fixture),
    },
  };
};

prove("14-stability-program-review", solve, {
  "every wrong way to count the working days gives another date": (fixture, { answers }) => {
    const site = program(fixture);
    const { result_obtained_utc: obtained, decided_utc: decided } = site.investigations.get(ASKED.oos);
    const { holidays, site_closed_days: closed } = site.calendar;
    const wrong = {
      "calendar days": plusDays(dateOf(obtained), 3),
      "day 0 counted": site.workingDay(2, obtained),
      "holiday counted": site.workingDay(3, obtained, []),
      "closed day left out": site.workingDay(3, obtained, [...holidays, ...closed]),
      "from the decision of QA": site.workingDay(3, decided),
    };
    for (const [how, date] of Object.entries(wrong)) assert.notEqual(`${date}T00:00:00Z`, answers.Q2, how);
  },

  "a report was sent on the last day, or on the last day counted from the decision of QA": (fixture) => {
    const site = program(fixture);
    for (const { report_id: id, investigation_id: oosId, submitted_utc: submitted, date_first_known: firstKnown } of fixture.records.field_alert_reports) {
      const oos = site.investigations.get(oosId);
      const isLate = dateOf(submitted) > site.dueDate(oos);
      assert.equal(dateOf(submitted), isLate ? site.workingDay(3, oos.decided_utc) : site.dueDate(oos), id);
      if (isLate) assert.equal(firstKnown, dateOf(oos.decided_utc), id);
      // A report that is on time looks late to anyone who counts calendar days.
      else assert.ok(time(dateOf(submitted)) - time(dateOf(oos.result_obtained_utc)) > 3 * DAY, id);
    }
  },

  "the trend check does not hang on a detail": (fixture, { answers }) => {
    const site = program(fixture);
    const { line, step, isOut, study } = askedTrend(site);
    const limit = frac(site.stability.trend_limit_points);
    assert.ok(!isOut);
    assert.ok(less(limit, step), "the drop from the last result alone would mislead");
    const all = site.series(study);
    const earlier = all.slice(0, -1);
    const wrong = [lineAt(all, 18), lineAt(earlier.slice(-2), 18), lineAt([earlier[0], earlier.at(-1)], 18), lineAt(earlier.slice(1), 18), frac(earlier.at(-1).y)];
    for (const value of wrong) assert.notEqual(halfUp(value, 1), answers.Q3);
    assert.ok(less(gap(halfUp(line, 2), answers.Q3), frac(0.04)), "the answer is not near a rounding boundary");

    const out = site.trend.filter((t) => t.isOut);
    assert.equal(out.length, 2);
    for (const { point } of out) assert.ok(!site.fails(point), "out of trend, but inside the specification");
    for (const evaluation of fixture.records.trend_evaluations) {
      const evaluated = out.find((t) => site.evaluationOf(t) === evaluation);
      assert.ok(dateOf(evaluation.opened_utc) <= site.workingDay(5, evaluated.point.result_utc));
      const points = site.series(evaluated.study);
      const upTo = points.filter((p) => p.x <= month(evaluated.point));
      assert.ok(evaluation.conclusion.includes(`${halfUp(lineAt(upTo, 24), 1)}% at 24 months`));
      // The next result is in trend whether or not the evaluated one is left in the line.
      const without = upTo.slice(0, -1);
      assert.ok(less(abs(sub(frac(points.at(-1).y), lineAt(without, points.at(-1).x))), limit));
    }
  },

  "the significant change is the same in points and in percent": (fixture, { answers }) => {
    const site = program(fixture);
    const accelerated = fixture.records.stability_studies.flatMap((study) => study.accelerated.map((point) => ({ study, point })));
    for (const { study, point } of accelerated) {
      const change = site.changeOf(study, point);
      const relative = div(mul(frac(100), change), frac(study.initial.assay_pct));
      assert.equal(less(change, frac(5)), less(relative, frac(5)), study.study_id);
      assert.ok(!site.failsAssay(point.assay_pct), "no accelerated assay is outside the specification");
    }
    const [lowest] = accelerated.sort((a, b) => a.point.assay_pct - b.point.assay_pct);
    assert.ok(!answers.Q4.includes(lowest.study.batch_record_id), "the lowest assay is not a significant change");
  },

  "each investigation agrees with itself and with the table of its study": (fixture) => {
    const site = program(fixture);
    for (const oos of fixture.records.oos_investigations) {
      const { investigation_id: id, repeat_results: repeats, full_scale_investigation_opened_utc: opened, laboratory_finding: finding } = oos;
      const study = site.studies.get(oos.study_id);
      const row = { "Long-term": study.long_term, Accelerated: study.accelerated }[oos.storage].find((point) => point.time_point === oos.time_point);
      assert.equal(row.oos_investigation_id, id);
      const standing = site.isInvalidated(oos) ? repeats[0] : { result_pct: oos.initial_result_pct, result_utc: oos.result_obtained_utc };
      assert.equal(site.isAssay(oos) ? row.assay_pct : row.degradation_product_a_pct, standing.result_pct, id);
      assert.equal(row.result_utc, standing.result_utc, id);

      assert.ok(time(oos.result_obtained_utc) < time(oos.finding_recorded_utc) && time(oos.finding_recorded_utc) < time(oos.decided_utc), id);
      for (const repeat of repeats) {
        assert.notEqual(repeat.analyst_id, oos.analyst_id);
        // A repeat replaces an invalidated result. Otherwise it is one of the facts that QA decides on.
        assert.equal(time(repeat.result_utc) > time(oos.decided_utc), site.isInvalidated(oos), id);
        assert.ok(time(repeat.result_utc) > time(oos.finding_recorded_utc), id);
      }
      if (site.isInvalidated(oos)) {
        assert.ok(finding.includes(`${site.corrected(oos)}%`), id);
        assert.deepEqual([opened, oos.corrective_action === null], [null, false], id);
      } else {
        // No laboratory cause, so a full-scale investigation follows the decision.
        assert.equal(site.corrected(oos), null, id);
        assert.ok(time(opened) > time(oos.decided_utc), id);
      }
    }
  },

  "nothing else in the records is out of order": (fixture) => {
    const site = program(fixture);
    for (const batch of fixture.records.batch_records) {
      const shipped = batch.shipments.reduce((sum, shipment) => sum + shipment.bottles, 0);
      assert.equal(batch.bottles_packed, batch.bottles_for_stability_and_retention + shipped + batch.bottles_in_warehouse, batch.record_id);
      for (const shipment of batch.shipments) assert.ok(batch.status === "RELEASED" && time(shipment.shipped_utc) > time(batch.status_changed_utc));
      if (batch.record_id === ASKED.batch) assert.ok(batch.status === "RELEASED" && !site.hasPassed(batch.expiry_utc) && batch.bottles_in_warehouse > 0);
    }
    for (const study of fixture.records.stability_studies) {
      assert.ok(time(site.batchOf(study).manufactured_utc) < time(study.initial.result_utc) && time(study.initial.result_utc) < time(study.started_utc));
      for (const point of [...study.long_term, ...study.accelerated, ...study.intermediate]) {
        const taken = time(point.result_utc) - time(point.pulled_utc);
        assert.ok(taken > 0 && taken <= site.stability.test_window_days * DAY && site.hasPassed(point.result_utc), `${study.study_id} ${point.time_point}`);
      }
      if (study.six_month_review) assert.ok(study.accelerated.every((point) => time(point.result_utc) < time(study.six_month_review.reviewed_utc)));
    }
  },
});
