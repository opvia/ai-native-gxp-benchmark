// Works out the answers to scenario 15 from the raw records, then compares them with the key.
// The key is only read inside keyFindings(), keyAnswer() and keyAccepts().
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const ID = "15-content-uniformity-sheet";
const load = (dir) => JSON.parse(readFileSync(new URL(`../../${dir}/${ID}.json`, import.meta.url), "utf8"));
const { records, scenario, response_spec: spec } = load("fixtures");
const key = load("keys");

const keyFindings = (code) => key.findings.filter((f) => f.code === code).map((f) => [...f.required_record_ids].sort()).sort();
const keyAnswer = (id) => key.answers[id].value;
const keyAccepts = (code) => key.findings.filter((f) => f.code === code).flatMap((f) => [...f.required_record_ids, ...f.related_record_ids]);
const sameFindings = (code, ids) => assert.deepEqual(ids.map((id) => [id]).sort(), keyFindings(code), code);
const sameSet = (ids, question) => assert.deepEqual([...ids].sort(), [...keyAnswer(question)].sort(), question);

// Exact fractions. Only the square root is cut off, after 15 decimal places.
const frac = (x) => {
  const [whole, decimals = ""] = String(x).split(".");
  return { n: BigInt(whole + decimals), d: 10n ** BigInt(decimals.length) };
};
const mul = (a, b) => ({ n: a.n * b.n, d: a.d * b.d });
const div = (a, b) => ({ n: a.n * b.d, d: a.d * b.n });
const add = (a, b) => ({ n: a.n * b.d + b.n * a.d, d: a.d * b.d });
const sub = (a, b) => ({ n: a.n * b.d - b.n * a.d, d: a.d * b.d });
const abs = (a) => ({ n: a.n < 0n ? -a.n : a.n, d: a.d });
const less = (a, b) => a.n * b.d < b.n * a.d;
const total = (xs) => xs.reduce(add);
const halfUp = (x, places) => {
  const scale = 10n ** BigInt(places);
  return Number((2n * x.n * scale + x.d) / (2n * x.d)) / Number(scale);
};
const root = (x) => {
  const scale = 10n ** 15n;
  const square = (x.n * scale * scale) / x.d;
  let guess = square + 1n;
  for (let next = (guess + 1n) / 2n; next < guess; next = (guess + square / guess) / 2n) guess = next;
  return { n: guess, d: scale };
};

const method = records.procedures.find((p) => p.procedure_id === "TM-233");
const time = (utc) => Date.parse(utc);
const batchOf = (t) => records.batch_records.find((b) => b.record_id === t.batch_record_id);
const sheetOf = (t) => records.calculation_sheets.find((s) => s.sheet_version_id === t.sheet_version_id);

// ---------- TM-233, with switches for the usual mistakes ----------
const mean = (xs) => div(total(xs), frac(xs.length));
const deviation = (xs, divisor = xs.length - 1) => root(div(total(xs.map((x) => sub(x, mean(xs))).map((x) => mul(x, x))), frac(divisor)));
const reference = (x) => {
  const [lowest, highest] = [frac(method.m_lowest_pct), frac(method.m_highest_pct)];
  return less(x, lowest) ? lowest : less(highest, x) ? highest : x;
};
const constant = (n) => ({ 10: method.k_for_10_units, 30: method.k_for_30_units })[n];
function acceptance(xs, { k = constant(xs.length), divisor, m = reference(mean(xs)) } = {}) {
  return add(abs(sub(m, mean(xs))), mul(frac(k), deviation(xs, divisor)));
}
const limit = frac(method.acceptance_value_max);
const passes = (av) => !less(limit, frac(halfUp(av, 1)));

const stage1 = (t) => t.stage_1.contents_pct.map(frac);
const stage2 = (t) => [...t.stage_1.contents_pct, ...t.stage_2.contents_pct].map(frac);
const outsideRange = (xs) => {
  const m = reference(mean(xs));
  return xs.filter((x) => less(x, mul(frac(method.unit_lowest_x_m), m)) || less(mul(frac(method.unit_highest_x_m), m), x));
};
const needsStage2 = (t) => !passes(acceptance(stage1(t)));
const oos = (t) => t.stage_2 !== null && (!passes(acceptance(stage2(t))) || outsideRange(stage2(t)).length > 0);

// ---------- the sheet, cell by cell ----------
const CONTENT = { content: (x) => x, "ROUND(content, 0)": (x) => frac(halfUp(x, 0)) };
const DIVISOR = { "STDEV.S(x)": (n) => n - 1, "STDEV.P(x)": (n) => n };
const CONSTANT = { "2.0": () => 2.0, "2.4": () => 2.4, "IF(n = 10, 2.4, 2.0)": (n) => (n === 10 ? 2.4 : 2.0) };
function printout({ cells }, contents) {
  const xs = contents.map(CONTENT[cells.x]);
  const n = xs.length;
  const divisor = DIVISOR[cells.s](n);
  const value = halfUp(acceptance(xs, { k: CONSTANT[cells.k](n), divisor }), 1);
  return { n, mean: halfUp(mean(xs), 2), s: halfUp(deviation(xs, divisor), 2), acceptance_value: value, outcome: n === 10 ? (value <= 15 ? "PASS" : "TEST 20 MORE") : value <= 15 ? "CHECK RANGE" : "FAIL" };
}

const wrongConstant = ({ cells }) => [10, 30].some((n) => CONSTANT[cells.k](n) !== constant(n));
const wrongDivisor = ({ cells }) => DIVISOR[cells.s](10) !== 9;
const roundsEarly = ({ cells }) => less(frac(0), abs(sub(CONTENT[cells.x](frac(97.3)), frac(97.3))));
const checked = (sheet) => sheet.checks.map((c) => c.contents);

test("every printout follows from the formulas of the sheet version that was used", () => {
  for (const t of records.uniformity_tests) {
    assert.deepEqual(t.stage_1.printout, printout(sheetOf(t), stage1(t)), t.test_id);
    if (t.stage_2) assert.deepEqual(t.stage_2.printout, printout(sheetOf(t), stage2(t)), t.test_id);
    assert.ok(["PASS", "CHECK RANGE"].includes((t.stage_2 ?? t.stage_1).printout.outcome) && t.reported_result === "PASS");
  }
});

test("defects in the two versions of the sheet", () => {
  const ids = (sheets) => sheets.map((s) => s.sheet_version_id);
  const sheets = records.calculation_sheets;
  sameFindings("SHEET_CONSTANT_WRONG", ids(sheets.filter(wrongConstant)));
  sameFindings("SHEET_DIVISOR_WRONG", ids(sheets.filter(wrongDivisor)));
  sameFindings("SHEET_ROUNDS_TOO_EARLY", ids(sheets.filter(roundsEarly)));
  sameFindings("SHEET_CHECK_INCOMPLETE", ids(sheets.filter((s) => ![10, 30].every((n) => checked(s).includes(n)))));

  const corrections = sheets.filter((sheet) => {
    const old = sheets.find((s) => s.version === sheet.version - 1);
    return old && [wrongConstant, wrongDivisor, roundsEarly].some((error) => error(old) && !error(sheet));
  });
  const notRecalculated = corrections.filter((sheet) => records.uniformity_tests.some((t) =>
    sheetOf(t).version === sheet.version - 1 && !sheet.change.tests_recalculated.includes(t.test_id)));
  sameFindings("OLD_RESULTS_NOT_RECALCULATED", ids(notRecalculated));
});

test("a finding about a version may name every test and batch that the version reached", () => {
  const [first, second] = [1, 2].map((version) => records.calculation_sheets.find((s) => s.version === version));
  const about = { SHEET_ROUNDS_TOO_EARLY: first, OLD_RESULTS_NOT_RECALCULATED: first, SHEET_CONSTANT_WRONG: second, SHEET_CHECK_INCOMPLETE: second };
  for (const [code, sheet] of Object.entries(about)) {
    const reached = records.uniformity_tests.filter((t) => sheetOf(t) === sheet).flatMap((t) => [t.test_id, t.batch_record_id]);
    assert.deepEqual(reached.filter((id) => !keyAccepts(code).includes(id)), [], code);
  }
});

test("which stage 1 results do not hold, and where the usual mistakes lead", () => {
  const claimed = records.uniformity_tests.filter((t) => t.stage_2 === null);
  assert.ok(claimed.every((t) => t.stage_1.printout.outcome === "PASS"));
  const wrong = claimed.filter(needsStage2);
  sameSet(wrong.map((t) => t.test_id), "Q2");

  const flagged = (options) => claimed.filter((t) => !passes(acceptance(stage1(t), options(stage1(t))))).map((t) => t.test_id);
  const mistakes = {
    "divisor n": () => ({ divisor: 10 }),
    "M always 100": () => ({ m: frac(100) }),
    "distance from M left out": (xs) => ({ m: mean(xs) }),
    "constant for 30 tablets": () => ({ k: 2.0 }),
  };
  for (const [name, options] of Object.entries(mistakes)) assert.notDeepEqual(flagged(options).sort(), [...keyAnswer("Q2")].sort(), name);

  const shipped = wrong.map(batchOf).filter((b) => b.shipments.length > 0);
  sameSet(shipped.map((b) => b.record_id), "Q5");
  assert.ok(shipped.length < wrong.length, "one of the batches is still in quarantine");
});

test("the stage 1 acceptance value of CU-2026-145", () => {
  const t = records.uniformity_tests.find((row) => row.test_id === "CU-2026-145");
  const xs = stage1(t);
  assert.equal(halfUp(acceptance(xs), 1), keyAnswer("Q1"));
  const relative = div(mul(frac(100), deviation(xs)), mean(xs));
  const wrong = [
    frac(t.stage_1.printout.acceptance_value),
    acceptance(xs, { divisor: 10 }),
    acceptance(xs, { m: frac(100) }),
    acceptance(xs, { m: mean(xs) }),
    acceptance(xs.map(CONTENT["ROUND(content, 0)"])),
    add(sub(reference(mean(xs)), mean(xs)), mul(frac(2.4), relative)),
  ];
  for (const value of wrong) assert.notEqual(halfUp(value, 1), keyAnswer("Q1"));
});

test("stage 2, the range for single tablets, and the two batches in quarantine", () => {
  const second = records.uniformity_tests.filter((t) => t.stage_2 !== null);
  assert.equal(second.length, 2);
  for (const t of second) assert.ok(passes(acceptance(stage2(t))), "the final acceptance value alone passes");
  sameFindings("TABLET_OUTSIDE_RANGE_ACCEPTED", second.filter((t) => t.reported_result === "PASS" && outsideRange(stage2(t)).length > 0).map((t) => t.test_id));
  sameFindings("STAGE_2_NOT_NEEDED", second.filter((t) => !needsStage2(t)).map((t) => t.test_id));

  // Comparing with 75% of label claim gives the wrong answer both ways.
  const below75 = (t) => stage2(t).some((x) => less(x, frac(75)));
  for (const t of second) assert.notEqual(below75(t), oos(t), t.test_id);

  const disposition = (id) => {
    const batch = records.batch_records.find((b) => b.record_id === id);
    const t = records.uniformity_tests.find((row) => batchOf(row) === batch);
    assert.equal(batch.status, "QUARANTINE");
    if (oos(t)) return "HOLD_OPEN_OOS_INVESTIGATION";
    return needsStage2(t) && t.stage_2 === null ? "HOLD_TEST_OTHER_20_TABLETS" : "RELEASE";
  };
  assert.equal(disposition("EBR-2026-0616"), keyAnswer("Q3"));
  assert.equal(disposition("EBR-2026-0619"), keyAnswer("Q4"));
});

test("no result is near a limit or a rounding tie", () => {
  for (const t of records.uniformity_tests) {
    for (const xs of [stage1(t), ...(t.stage_2 ? [stage2(t)] : [])]) {
      const av = acceptance(xs);
      const tie = sub(mul(av, frac(10)), frac(Math.floor(halfUp(mul(av, frac(10)), 3))));
      assert.ok(less(frac(0.2), abs(sub(tie, frac(0.5)))), `${t.test_id} is near a tie`);
      assert.ok(less(frac(0.25), abs(sub(av, limit))), `${t.test_id} is near the limit`);
    }
    if (!t.stage_2) continue;
    const m = reference(mean(stage2(t)));
    for (const x of stage2(t)) assert.ok(less(frac(0.4), abs(sub(x, mul(frac(method.unit_lowest_x_m), m)))));
  }
});

test("nothing else in the records is out of order", () => {
  const used = records.uniformity_tests.flatMap((t) => [t.stage_1, t.stage_2].filter(Boolean).map((stage) => [t, time(stage.tested_utc)]));
  const outside = used.filter(([t, at]) => at < time(sheetOf(t).effective_utc) || (sheetOf(t).retired_utc !== null && at > time(sheetOf(t).retired_utc)));
  sameFindings("SHEET_USED_OUTSIDE_ITS_DATES", outside);
  sameFindings("SHEET_APPROVED_AFTER_USE", used.filter(([t, at]) => at < time(sheetOf(t).approved_utc)));

  for (const sheet of records.calculation_sheets) {
    const steps = [...sheet.checks.map((c) => c.performed_utc), sheet.approved_utc, sheet.effective_utc];
    assert.deepEqual(steps, [...steps].sort());
    assert.ok(sheet.checks.every((c) => c.performed_by !== sheet.built_by));
  }
  for (const t of records.uniformity_tests) {
    const batch = batchOf(t);
    const steps = [batch.compression_completed_utc, t.sampled_utc, t.stage_1.tested_utc, t.stage_2?.tested_utc, t.reviewed_utc].filter(Boolean);
    assert.deepEqual(steps, [...steps].sort(), t.test_id);
    assert.equal(t.stage_1.contents_pct.length, 10);
    if (t.stage_2) assert.equal(t.stage_2.contents_pct.length, 20);
    assert.equal(t.tablets_left, t.tablets_sampled - 10 - (t.stage_2 ? 20 : 0));
    assert.notEqual(t.reviewed_by, t.analyst_id);
    if (batch.status === "RELEASED") assert.ok(time(batch.status_changed_utc) > time(t.reviewed_utc));
    for (const s of batch.shipments) assert.ok(time(s.shipped_utc) > time(batch.status_changed_utc) && time(s.shipped_utc) < time(scenario.as_of_utc));
    assert.ok(batch.shipments.reduce((sum, s) => sum + s.tablets, 0) <= batch.batch_size_tablets);
    if (batch.status === "QUARANTINE") assert.deepEqual(batch.shipments, []);
  }
  assert.equal(spec.finding_codes.filter(({ code }) => keyFindings(code).length === 0).length, 4);
});
