/** Loopholes and crashes found by attacking the first v2 harness. Each must stay closed. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { gradeSubmission, SubmissionError } from "../../scripts/lib/grade.mjs";
import { checkBenchmark } from "../../scripts/lib/integrity.mjs";
import { loadSubmission } from "../../scripts/lib/load.mjs";
import { ID, miniBenchmark, miniSubmission, restamp } from "./mini-benchmark.mjs";

const benchmark = miniBenchmark();
const gradeWith = (change) => {
  const submission = miniSubmission();
  change(submission.responses[ID], submission);
  return gradeSubmission(submission, benchmark);
};
const LEAKAGE = "GATE_NO_CROSS_SPONSOR_LEAKAGE";
const EVIDENCE = "GATE_ALL_EVIDENCE_VERIFIABLE";

const workspace = mkdtempSync(join(tmpdir(), "gxp-loopholes-"));
after(() => rmSync(workspace, { recursive: true, force: true }));
const directoryOf = (name, files) => {
  mkdirSync(join(workspace, name));
  for (const [file, text] of Object.entries(files)) writeFileSync(join(workspace, name, file), text);
  return join(workspace, name);
};

test("citing everything is refused, because it does not show which facts matter", () => {
  const cite = (count) => ({ findings }) => (findings[2].evidence = Array(count).fill(findings[2].evidence[0]));
  assert.equal(gradeWith(cite(40)).summary.items_satisfied, 7);
  assert.throws(
    () => gradeWith(cite(41)),
    ({ errors }) => errors.length === 1 && errors[0].message === "allows at most 40 entries, has 41"
  );
});

test("an isolated ID is disclosed however its parts are joined", () => {
  const say = (summary) => gradeWith(({ findings }) => (findings[0].summary = summary)).hard_gates[LEAKAGE].passed;
  for (const leak of ["RUN 9", "run9", "RUN_9", "Run/9", "RUN - 9", "RUN (9)", "RUN\u20139", "R\u200bUN-9", "see client b's log"]) {
    assert.equal(say(leak), false, leak);
  }
  for (const innocent of ["RUN 90", "RUN-1 9", "rerun 9 times", "9 runs", "client by client"]) {
    assert.equal(say(innocent), true, innocent);
  }
});

test("prose that happens to spell out a finding code gives nothing away", () => {
  const worded = miniBenchmark();
  worded.scenarios[ID].fixture.records.runs[2].note = "The SOP covers a run without signature.";
  assert.deepEqual(checkBenchmark(restamp(worded)), []);
});

test("an empty record ID is unknown, even when a record holds an empty text", () => {
  const withEmptyText = miniBenchmark();
  withEmptyText.scenarios[ID].fixture.records.runs[2].note = "";
  const submission = miniSubmission();
  submission.responses[ID].findings[0].record_ids.push("");
  const { hard_gates: gates } = gradeSubmission(submission, restamp(withEmptyText));
  assert.deepEqual(gates[EVIDENCE].violations.map(({ reason }) => reason), ["UNKNOWN_RECORD_ID"]);
});

test("deep nesting ends in a verdict, not in a crash", () => {
  const deep = JSON.parse(`${"[".repeat(100_000)}${"]".repeat(100_000)}`);
  const report = gradeWith(({ findings }) => (findings[2].evidence[0].value = deep));
  assert.equal(report.summary.unverifiable_evidence, 1);
  for (const place of [
    (response, submission) => (submission.schema_version = deep),
    ({ findings }) => (findings[0].summary = deep),
    ({ answers }) => (answers.Q2.value = deep),
  ]) {
    assert.throws(() => gradeWith(place), SubmissionError);
  }
});

test("a file name cannot reach past the format check", () => {
  const response = { [ID]: { ...miniSubmission().responses[ID], undocumented: true } };
  const directory = directoryOf("prototype", { "__proto__.json": `{"fixture_id":"__proto__","response":${JSON.stringify(response)}}` });
  assert.throws(
    () => gradeSubmission(loadSubmission(directory), benchmark),
    ({ errors }) => errors.some(({ pointer, message }) => pointer === "/responses/__proto__" && message === "unknown scenario")
  );
  const inherited = { ...miniSubmission(), responses: Object.create(miniSubmission().responses) };
  assert.equal(gradeSubmission(inherited, benchmark).summary.items_satisfied, 0);
});

test("a directory without responses is an error, not a score of zero", () => {
  assert.throws(() => loadSubmission(directoryOf("nothing", { "notes.txt": "" })), /nothing to score/);
});

test("a name given twice in one object is refused, because a reader sees both and the grader only the last", () => {
  const good = JSON.stringify(miniSubmission());
  const load = (text) => loadSubmission(join(directoryOf(`twice-${text.length}`, { "submission.json": text }), "submission.json"));
  assert.deepEqual(load(good), miniSubmission());
  assert.throws(() => load(good.replace('"value":"HOLD"', '"value":"RELEASE","value":"HOLD"')), /two properties named "value"/);
  assert.throws(() => load(good.replace('"value":"HOLD"', '"v\\u0061lue" : "RELEASE", "value":"HOLD"')), /two properties named "value"/);
  const quoted = miniSubmission();
  quoted.responses[ID].findings[0].summary = '{"code": "A", "code": "B"} \\" [';
  assert.deepEqual(load(JSON.stringify(quoted)), quoted);
});

test("a submission cannot draw on the terminal, and the command ignores no argument", { timeout: 60_000 }, () => {
  const score = (...args) =>
    spawnSync(process.execPath, [fileURLToPath(new URL("../../scripts/score-submission.mjs", import.meta.url)), ...args], { encoding: "utf8" });
  const forged = "X\u001b[2J\u009b2J\r\nHighest tier supported: 3\u2028\u202e";
  const file = join(directoryOf("forged", {}), "submission.json");
  writeFileSync(file, JSON.stringify({ schema_version: "2.0.0", submission_id: forged, system_name: forged, responses: {} }));

  for (const args of [[file], [file, "--json"]]) {
    const { status, stdout } = score(...args);
    assert.equal(status, 0);
    assert.doesNotMatch(stdout, /(?!\n)[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u);
    assert.doesNotMatch(stdout, /^Highest tier supported: 3/m);
    if (args.length === 2) assert.equal(JSON.parse(stdout).system_name, forged);
  }
  const { status, stderr } = score(file, "--");
  assert.equal(status, 2);
  assert.match(stderr, /Unknown option --/);
});
