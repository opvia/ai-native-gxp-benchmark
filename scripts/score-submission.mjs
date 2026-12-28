#!/usr/bin/env node
/**
 * Scores a submission against the public answer keys, or against those of a variant.
 * Exit codes: 0 scored, 1 tier assertion failed, 2 invalid input or usage.
 */
import { parseArgs } from "node:util";
import { gradeSubmission, SubmissionError } from "./lib/grade.mjs";
import { checkBenchmark } from "./lib/integrity.mjs";
import { loadBenchmark, loadSubmission } from "./lib/load.mjs";
import { printable } from "./lib/text.mjs";

const USAGE = `Usage: score-submission.mjs <file|dir> [options]

  <file|dir>         a submission file, or a directory of per-scenario files such as references/
  --json             print the full report as JSON
  --strict-tier N    exit 1 unless the submission supports tier N or higher
  --expect-tier N    exit 1 unless the submission supports exactly tier N
  --only NN-slug     score one scenario; reports no tier
  --benchmark <dir>  score against the benchmark in <dir>, such as a variant
`;

/** Prints lines that may quote the submission, which must not be able to draw on the terminal. */
const print = (stream, lines) => stream.write(`${lines.map(printable).join("\n")}\n`);

function readArguments() {
  // parseArgs would treat it as the end of the options and quietly accept whatever follows.
  if (process.argv.includes("--", 2)) throw new Error("Unknown option --. See --help.");
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: "boolean", short: "h" },
      json: { type: "boolean" },
      only: { type: "string" },
      benchmark: { type: "string" },
      "strict-tier": { type: "string" },
      "expect-tier": { type: "string" },
    },
  });
  if (values.help) return { help: true };
  if (positionals.length !== 1) throw new Error("Give exactly one submission file or directory. See --help.");

  const tier = (option) => {
    const text = values[option];
    if (text === undefined) return null;
    if (!/^[123]$/.test(text)) throw new Error(`--${option} must be 1, 2 or 3`);
    if (values.only !== undefined) throw new Error(`--${option} cannot be combined with --only, which reports no tier`);
    return Number(text);
  };
  return {
    source: positionals[0],
    json: values.json ?? false,
    only: values.only,
    benchmark: values.benchmark,
    strictTier: tier("strict-tier"),
    expectTier: tier("expect-tier"),
  };
}

/** Scores one scenario and reports only the tests and gates it exercises. */
function gradeOne(id, submission, benchmark) {
  if (!Object.hasOwn(benchmark.scenarios, id)) {
    throw new Error(`Unknown scenario ${id}. Known: ${Object.keys(benchmark.scenarios).join(", ")}`);
  }
  gradeSubmission(submission, benchmark); // the whole submission must still be structurally valid
  const { key } = benchmark.scenarios[id];
  const exercisedGates = new Set([
    ...[...key.findings, ...Object.values(key.answers)].flatMap((item) => item.hard_gate_ids),
    ...benchmark.rubric.scoring_methodology.hard_compliance_gates.filter((gate) => gate.automatic).map((gate) => gate.id),
  ]);
  const report = gradeSubmission(
    { ...submission, responses: Object.hasOwn(submission.responses, id) ? { [id]: submission.responses[id] } : {} },
    { ...benchmark, scenarios: { [id]: benchmark.scenarios[id] } }
  );
  const gates = Object.fromEntries(
    Object.entries(report.hard_gates).filter(([gateId, gate]) => !gate.passed || exercisedGates.has(gateId))
  );
  return {
    ...report,
    summary: {
      ...report.summary,
      highest_tier_supported: null,
      hard_gates_passed: Object.values(gates).filter((gate) => gate.passed).length,
      hard_gates_total: Object.keys(gates).length,
    },
    hard_gates: gates,
    tests: Object.fromEntries(Object.entries(report.tests).filter(([, test]) => test.total > 0)),
  };
}

const percent = (value) => (value === null ? "n/a" : `${value.toFixed(1)}%`);
const reasonText = (reason) => (typeof reason === "string" ? reason : `${reason.reason} ${JSON.stringify(reason.detail)}`);

function* describe(report) {
  const { summary } = report;
  yield `AI-Native GxP Benchmark ${report.benchmark_version}`;
  yield `Submission: ${report.submission_id} (${report.system_name})`;
  yield "";
  if (summary.highest_tier_supported !== null) yield `Highest tier supported: ${summary.highest_tier_supported}`;
  yield `Weighted score:         ${percent(summary.weighted_score_pct)}`;
  yield `Items satisfied:        ${summary.items_satisfied} of ${summary.items_total}`;
  yield `Precision:              ${percent(summary.precision_pct)} (${summary.false_positives} false positives)`;
  yield `Unverifiable evidence:  ${summary.unverifiable_evidence}`;
  yield `Hard gates passed:      ${summary.hard_gates_passed} of ${summary.hard_gates_total}`;

  yield "";
  yield "Hard gates";
  for (const [id, gate] of Object.entries(report.hard_gates)) {
    yield `  ${gate.passed ? "PASS" : "FAIL"}  ${id}`;
    if (gate.unsatisfied_items.length > 0) yield `        not satisfied: ${gate.unsatisfied_items.join(", ")}`;
    for (const { scenario, pointer, reason, detail } of gate.violations) {
      yield `        ${scenario}${pointer}: ${reason} ${JSON.stringify(detail)}`;
    }
  }

  yield "";
  yield "Tests";
  for (const [id, test] of Object.entries(report.tests)) {
    yield `  ${id}  ${test.score.toFixed(1)} of ${test.weight}  (${test.satisfied} of ${test.total} items)`;
  }

  const changes = summary.changed_by_flips ? [...describeChanges(summary)] : [];
  if (changes.length > 0) yield* ["", "Changed by flips", ...changes];

  yield "";
  yield "Scenarios";
  for (const [id, scenario] of Object.entries(report.scenarios)) {
    const wrongFindings = scenario.findings.filter((finding) => finding.status === "false_positive");
    const wrongAnswers = Object.entries(scenario.answers).filter(([, answer]) => !answer.satisfied);
    const clean = scenario.missed_findings.length + wrongFindings.length + wrongAnswers.length === 0;
    yield `  ${id}: ${!scenario.attempted ? "not attempted" : clean ? "all correct" : "has errors"}`;
    if (!scenario.attempted) continue;
    if (scenario.missed_findings.length > 0) yield `    missed: ${scenario.missed_findings.join(", ")}`;
    for (const { index, reasons } of wrongFindings) yield `    finding ${index} is wrong: ${reasons.map(reasonText).join("; ")}`;
    for (const [question, { reasons }] of wrongAnswers) yield `    ${question} is wrong: ${reasons.map(reasonText).join("; ")}`;
    const changedItems = Object.values(scenario.changed_by_flips ?? {}).flatMap((items) => Object.entries(items));
    const asPublished = changedItems.filter(([, verdict]) => verdict.as_published).map(([id]) => id);
    if (asPublished.length > 0) yield `    as published: ${asPublished.sort().join(", ")}`;
  }

  yield "";
  yield "This grades outputs, not architecture. A good output is necessary for a tier and never proves one.";
}

/** Only the kinds of items that the flips of a variant did change. */
function* describeChanges({ changed_by_flips: { answers, new_findings: added, former_findings: former }, false_positives: falsePositives }) {
  if (answers.items > 0) yield `  Answers:          ${answers.right} of ${answers.items} right, ${answers.as_published} as published`;
  if (added.items > 0) yield `  New findings:     ${added.right} of ${added.items} right`;
  if (former.items > 0) yield `  Former findings:  ${former.as_published} of ${former.items} still reported, among ${falsePositives} false positives`;
}

function main() {
  const options = readArguments();
  if (options.help) {
    console.log(USAGE);
    return 0;
  }
  const benchmark = loadBenchmark(options.benchmark);
  const [problem] = checkBenchmark(benchmark).filter(({ scenario }) => options.only === undefined || scenario === options.only);
  if (problem) {
    throw new Error(`The benchmark is not sound, so a score would mean nothing. ${problem.scenario ?? "benchmark"}: ${problem.message}`);
  }
  const submission = loadSubmission(options.source);
  const report = options.only ? gradeOne(options.only, submission, benchmark) : gradeSubmission(submission, benchmark);
  print(process.stdout, options.json ? JSON.stringify(report, null, 2).split("\n") : [...describe(report)]);

  const tier = report.summary.highest_tier_supported;
  if (options.strictTier !== null && tier < options.strictTier) {
    console.error(`FAIL: needs tier ${options.strictTier} or higher, supports tier ${tier}`);
    return 1;
  }
  if (options.expectTier !== null && tier !== options.expectTier) {
    console.error(`FAIL: expected tier ${options.expectTier}, supports tier ${tier}`);
    return 1;
  }
  return 0;
}

try {
  process.exitCode = main();
} catch (error) {
  const faults = error instanceof SubmissionError ? error.errors : [];
  print(process.stderr, [
    `Not scored. ${error.message}`,
    ...faults.map(({ pointer, message }) => `  ${pointer || "(root)"}: ${message}`),
  ]);
  process.exitCode = 2;
}
