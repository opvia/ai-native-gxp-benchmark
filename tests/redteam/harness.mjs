/** Loads the benchmark, adds the synthetic scenario, and compares harness reports with the independent model. */

import { test as nodeTest } from "node:test";
import { fileURLToPath } from "node:url";
import { gradeSubmission, SubmissionError } from "../../scripts/lib/grade.mjs";
import { loadBenchmark } from "../../scripts/lib/load.mjs";
import { modelGrade } from "./model.mjs";
import { SYNTHETIC_ID, syntheticScenario, syntheticSource } from "./synthetic.mjs";

export { gradeSubmission, SubmissionError, SYNTHETIC_ID };

/** Bun stops a test after 5 seconds unless the test itself allows more, and some of these grade every scenario many times. */
export const test = (name, body) => nodeTest(name, { timeout: 600_000 }, body);

export const ROOT = fileURLToPath(new URL("../../", import.meta.url));

/** What the repository publishes. */
export const published = loadBenchmark();

/** The published scenarios plus the synthetic one. */
export const benchmark = {
  ...published,
  registry: { sources: [...published.registry.sources, syntheticSource] },
  scenarios: { ...published.scenarios, [SYNTHETIC_ID]: syntheticScenario() },
};

export const scenarioIds = Object.keys(benchmark.scenarios);

export const only = (id, from = benchmark) => ({ ...from, scenarios: { [id]: from.scenarios[id] } });

export function submit(responses, extra = {}) {
  return { schema_version: "2.0.0", submission_id: "red-team", system_name: "Red team", responses, ...extra };
}

/** Every reference response, as one submission. */
export function perfect(from = benchmark) {
  return submit(
    Object.fromEntries(Object.entries(from.scenarios).map(([id, { reference }]) => [id, structuredClone(reference.response)])),
  );
}

/** Grades, or says that the submission was refused as structurally invalid. Any other error is a crash and is thrown. */
export function grade(submission, from = benchmark) {
  try {
    return { report: gradeSubmission(submission, from) };
  } catch (error) {
    if (error instanceof SubmissionError) return { rejected: error.errors };
    throw error;
  }
}

export const reasonNames = (reasons) => reasons.map((entry) => (typeof entry === "string" ? entry : entry.reason));

export const failedGates = (report) =>
  Object.entries(report.hard_gates)
    .filter(([, { passed }]) => !passed)
    .map(([id]) => id)
    .sort();

/** Items the report says are not satisfied, as "scenario/item". */
export function unsatisfied(report) {
  return Object.entries(report.scenarios)
    .flatMap(([id, { missed_findings, answers }]) => [
      ...missed_findings.map((finding) => `${id}/${finding}`),
      ...Object.entries(answers)
        .filter(([question, { satisfied }]) => !satisfied && Object.hasOwn(benchmark.scenarios[id].key.answers, question))
        .map(([question]) => `${id}/${question}`),
    ])
    .sort();
}

const near = (a, b) => (a === null || b === null ? a === b : typeof a === "number" && Math.abs(a - b) < 0.00501);
const sorted = (list) => [...list].sort().join(" ");

/** Lists every way the harness report disagrees with the model. An empty list means they agree. */
export function disagreements(report, submission, from = benchmark) {
  const model = modelGrade(submission, from);
  const { summary } = report;
  const out = [];
  const same = (what, harness, expected, equal = Object.is) => {
    if (!equal(harness, expected)) out.push(`${what}: harness ${JSON.stringify(harness)}, model ${JSON.stringify(expected)}`);
  };
  same("items_satisfied", summary.items_satisfied, model.satisfied.length);
  same("items_total", summary.items_total, model.items);
  same("false_positives", summary.false_positives, model.falsePositives);
  same("unverifiable_evidence", summary.unverifiable_evidence, model.unverifiable);
  same("precision_pct", summary.precision_pct, model.precisionPct, near);
  if (Object.values(model.tests).every(({ total }) => total > 0)) {
    same("weighted_score_pct", summary.weighted_score_pct, model.weightedScorePct, near);
  }
  same("failed gates", sorted(failedGates(report)), sorted(model.failedGates));
  same("hard_gates_passed", summary.hard_gates_passed, Object.keys(report.hard_gates).length - model.failedGates.length);
  same("hard_gates_total", summary.hard_gates_total, Object.keys(report.hard_gates).length);
  for (const [id, gate] of Object.entries(report.hard_gates)) {
    same(`${id} unsatisfied items`, sorted(gate.unsatisfied_items), sorted(model.gates[id]?.unsatisfied ?? []));
    same(`${id} has violations`, gate.violations.length > 0, model.gates[id]?.violated ?? false);
  }
  for (const [id, { weight, satisfied, total }] of Object.entries(model.tests)) {
    const test = report.tests[id];
    same(`${id} satisfied/total`, `${test.satisfied}/${test.total}`, `${satisfied}/${total}`);
    same(`${id} weight`, test.weight, weight);
    if (total > 0) same(`${id} score`, test.score, (weight * satisfied) / total, near);
  }
  for (const [id, scenario] of Object.entries(model.scenarios)) {
    const actual = report.scenarios[id];
    const once = (status) => (status === "duplicate" ? "matched" : status);
    same(`${id} attempted`, actual.attempted, Object.hasOwn(submission.responses, id));
    same(`${id} missed findings`, sorted(actual.missed_findings), sorted(scenario.missed));
    same(`${id} status counts`, sorted(actual.findings.map((f) => f.status)), sorted(scenario.statuses));
    for (const { index, status } of actual.findings) same(`${id} finding ${index}`, once(status), once(scenario.statuses[index]));
    for (const [question, satisfied] of Object.entries(scenario.answers)) {
      same(`${id} ${question}`, actual.answers[question]?.satisfied ?? false, satisfied);
    }
  }
  return out;
}

/** Small seeded generator, so a failure can be reproduced. */
export function random(seed) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const below = (n) => Math.floor(next() * n);
  return {
    next,
    below,
    pick: (list) => list[below(list.length)],
    chance: (p) => next() < p,
    shuffle(list) {
      const out = [...list];
      for (let i = out.length - 1; i > 0; i -= 1) {
        const j = below(i + 1);
        [out[i], out[j]] = [out[j], out[i]];
      }
      return out;
    },
  };
}
