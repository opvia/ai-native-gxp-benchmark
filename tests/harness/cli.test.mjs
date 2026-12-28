import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkBenchmark } from "../../scripts/lib/integrity.mjs";
import { loadBenchmark, loadSubmission } from "../../scripts/lib/load.mjs";
import { ID, miniBenchmark } from "./mini-benchmark.mjs";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const REFERENCES = join(ROOT, "references");
const workspace = mkdtempSync(join(tmpdir(), "gxp-benchmark-"));
after(() => rmSync(workspace, { recursive: true, force: true }));

const run = (script, ...args) => {
  const { status, stdout, stderr } = spawnSync(process.execPath, [join(ROOT, "scripts", script), ...args], { encoding: "utf8" });
  return { status, stdout, stderr };
};
const writeJson = (file, value) => {
  writeFileSync(file, JSON.stringify(value));
  return file;
};

/** Every case starts a process, which can be slow on a busy machine. */
const SLOW = { timeout: 60_000 };
const [scenario] = readdirSync(REFERENCES).map((name) => name.replace(".json", ""));
const empty = { schema_version: "2.0.0", submission_id: "e", system_name: "E", responses: {} };

for (const [what, args, expected] of [
  ["references support tier 3", [REFERENCES, "--strict-tier", "3"], 0],
  ["an empty submission is scored as tier 1", [writeJson(join(workspace, "empty.json"), empty), "--expect-tier", "1"], 0],
  ["a tier that is not reached", [join(workspace, "empty.json"), "--strict-tier", "2"], 1],
  ["a tier that is not the expected one", [REFERENCES, "--expect-tier", "1"], 1],
  ["no submission", [], 2],
  ["a missing file", [join(workspace, "absent.json")], 2],
  ["a file that is not JSON", [join(ROOT, "LICENSE")], 2],
  ["an unknown option", [REFERENCES, "--strict-teir", "3"], 2],
  ["an unknown tier", [REFERENCES, "--strict-tier", "4"], 2],
  ["an unknown scenario", [REFERENCES, "--only", "99-absent"], 2],
  ["a tier assertion on one scenario", [REFERENCES, "--only", scenario, "--strict-tier", "3"], 2],
]) {
  test(`score-submission exits ${expected}: ${what}`, SLOW, () => {
    assert.equal(run("score-submission.mjs", ...args).status, expected);
  });
}

test("a structurally invalid submission lists every error", SLOW, () => {
  const { status, stdout, stderr } = run("score-submission.mjs", writeJson(join(workspace, "invalid.json"), { responses: {} }));
  assert.equal(status, 2);
  assert.equal(stdout, "");
  for (const name of ["schema_version", "submission_id", "system_name"]) assert.match(stderr, new RegExp(`missing property "${name}"`));
});

test("--only scores one scenario and reports no tier", SLOW, () => {
  const { status, stdout } = run("score-submission.mjs", REFERENCES, "--only", scenario, "--json");
  assert.equal(status, 0);
  const report = JSON.parse(stdout);
  assert.deepEqual(Object.keys(report.scenarios), [scenario]);
  assert.equal(report.summary.highest_tier_supported, null);
  assert.equal(report.summary.weighted_score_pct, 100);
});

test("a directory submission is checked file by file", () => {
  const directory = join(workspace, "run-1");
  cpSync(REFERENCES, directory, { recursive: true });
  const [name] = readdirSync(directory);
  const file = join(directory, name);
  assert.equal(loadSubmission(directory).submission_id, "run-1");
  writeJson(file, { ...JSON.parse(readFileSync(file, "utf8")), fixture_id: "99-other", model: "x" });
  assert.throws(
    () => loadSubmission(directory),
    (error) => error.name === "SubmissionError" && error.errors.length === 2
  );
});

test("an incomplete scenario does not load", () => {
  const root = join(workspace, "incomplete");
  for (const name of ["fixtures", "keys", "references", "schemas", "rubric.json", "regulatory-sources.json"]) {
    cpSync(join(ROOT, name), join(root, name), { recursive: true });
  }
  assert.doesNotThrow(() => loadBenchmark(root));
  writeJson(join(root, "fixtures", "98-no-key.json"), {});
  assert.throws(() => loadBenchmark(root), /missing: keys\/98-no-key\.json, references\/98-no-key\.json/);
});

test("stamp-hashes repairs hashes and keeps intentional mismatches", SLOW, () => {
  const benchmark = miniBenchmark();
  const { fixture, key } = benchmark.scenarios[ID];
  fixture.records.runs[0].record_sha256 = "";
  fixture.records.runs[2].record_sha256 = "0".repeat(64);
  key.intentional_hash_mismatches.push("RUN-3");
  for (const folder of ["fixtures", "keys"]) mkdirSync(join(workspace, folder));
  const file = writeJson(join(workspace, "fixtures", `${ID}.json`), fixture);
  writeJson(join(workspace, "keys", `${ID}.json`), key);

  assert.equal(run("stamp-hashes.mjs", file).status, 0);
  benchmark.scenarios[ID].fixture = JSON.parse(readFileSync(file, "utf8"));
  assert.deepEqual(checkBenchmark(benchmark), []);
  assert.equal(run("stamp-hashes.mjs").status, 2);
});

test("generate-variant writes a benchmark that can be scored", SLOW, () => {
  const out = join(workspace, "variant");
  assert.equal(run("generate-variant.mjs", "--seed", "s", "--out", out).status, 0);
  const score = (submission, ...options) => run("score-submission.mjs", submission, "--benchmark", out, ...options).status;
  assert.equal(score(join(out, "references"), "--strict-tier", "3"), 0);
  assert.equal(score(REFERENCES, "--expect-tier", "1"), 0);

  const again = run("generate-variant.mjs", "--seed", "t", "--out", out);
  assert.equal(again.status, 2, "files of two variants must not mix");
  assert.match(again.stderr, /is not empty/);
});

test("generate-variant --only writes one scenario, which is scored on its own", SLOW, () => {
  const out = join(workspace, "one-scenario");
  assert.equal(run("generate-variant.mjs", "--seed", "s", "--out", out, "--only", scenario).status, 0);
  assert.deepEqual(readdirSync(join(out, "keys")), [`${scenario}.json`]);

  const { status, stdout } = run("score-submission.mjs", join(out, "references"), "--benchmark", out, "--only", scenario, "--json");
  assert.equal(status, 0);
  assert.equal(JSON.parse(stdout).summary.weighted_score_pct, 100);
  const asWhole = run("score-submission.mjs", join(out, "references"), "--benchmark", out);
  assert.equal(asWhole.status, 2, "one scenario supports no tier");
  assert.match(asWhole.stderr, /benchmark: no item exercises/);
});

test("generate-variant --flips chooses the flips", SLOW, () => {
  const readJson = (...names) => JSON.parse(readFileSync(join(...names), "utf8"));
  const [file] = readdirSync(join(ROOT, "flips"));
  const { fixture_id: id, flips: [{ flip_id: first }, { flip_id: second }] } = readJson(ROOT, "flips", file);
  for (const [list, applied] of [[`${second},${first}`, [first, second]], ["none", []]]) {
    const out = join(workspace, `flips-${list}`);
    const { status, stdout } = run("generate-variant.mjs", "--seed", "s", "--out", out, "--only", id, "--flips", list);
    assert.equal(status, 0);
    assert.match(stdout, new RegExp(`^Flips applied: ${applied.join(", ") || "none"}$`, "m"));
    assert.deepEqual(readJson(out, "keys", file).applied_flips, applied);
    const report = run("score-submission.mjs", join(out, "references"), "--benchmark", out, "--only", id).stdout;
    assert.equal(/^Changed by flips$/m.test(report), applied.length > 0, report);
    assert.doesNotMatch(report, /^ +as published:/m);
  }
});

for (const [what, args] of [
  ["no seed", ["--out", join(workspace, "a")]],
  ["no directory", ["--seed", "s"]],
  ["an unknown scenario", ["--seed", "s", "--out", join(workspace, "b"), "--only", "99-absent"]],
  ["an unknown option", ["--seed", "s", "--out", join(workspace, "c"), "--sed", "t"]],
  ["an unknown flip", ["--seed", "s", "--out", join(workspace, "d"), "--flips", "99-A"]],
]) {
  test(`generate-variant exits 2: ${what}`, SLOW, () => {
    assert.equal(run("generate-variant.mjs", ...args).status, 2);
  });
}
