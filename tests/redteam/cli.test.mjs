/** Runs the real scoring command in a subprocess. Exit codes: 0 scored, 1 tier assertion failed, 2 invalid input or usage. */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe } from "node:test";
import { published, ROOT, submit, test } from "./harness.mjs";

const SCORE = path.join(ROOT, "scripts/score-submission.mjs");
const REFERENCES = path.join(ROOT, "references");
const [firstId, { reference: firstReference }] = Object.entries(published.scenarios)[0];

const scratch = mkdtempSync(path.join(tmpdir(), "gxp-red-team-"));
after(() => rmSync(scratch, { recursive: true, force: true }));
let files = 0;

/** Writes text, or a value as JSON, and returns the path. */
function write(content, name = `submission-${(files += 1)}.json`) {
  const file = path.join(scratch, name);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
  return file;
}

function run(args, env = {}) {
  const result = spawnSync(process.execPath, [SCORE, ...args], {
    encoding: "utf8",
    timeout: 60_000,
    maxBuffer: 256 * 1024 * 1024,
    cwd: scratch,
    env: { ...process.env, ...env },
  });
  assert.equal(result.error, undefined);
  assert.equal(result.signal, null, "the command was killed");
  return { ...result, output: result.stdout + result.stderr };
}

/** The command must refuse: exit 2, a reason on stderr, nothing on stdout that looks like a score, and no stack trace. */
function refuses(args, ...mentions) {
  const result = run(args);
  assert.equal(result.status, 2, `exit ${result.status} for ${JSON.stringify(args)}\n${result.output.slice(0, 600)}`);
  assert.ok(result.stderr.trim().length > 0, "no reason was given on stderr");
  assert.doesNotMatch(result.output, /^\s+at .+:\d+:\d+\)?$/m, "a stack trace was printed");
  assert.doesNotMatch(result.stdout, /tier/i);
  for (const text of mentions) assert.ok(result.output.includes(text), `the message does not mention ${text}:\n${result.output.slice(0, 1500)}`);
  return result;
}

const empty = write(submit({}));

describe("scoring", () => {
  test("the references directory supports Tier 3", () => {
    const { status, stdout } = run([REFERENCES]);
    assert.equal(status, 0);
    assert.match(stdout, /tier\D*3/i);
  });

  test("a submission file scores the same as the directory it was built from", () => {
    const file = write(submit(Object.fromEntries(Object.entries(published.scenarios).map(([id, { reference }]) => [id, reference.response]))));
    const [a, b] = [run([file, "--json"]), run([REFERENCES, "--json"])].map(({ stdout }) => JSON.parse(stdout));
    assert.deepEqual(a.summary, b.summary);
    assert.deepEqual(a.scenarios, b.scenarios);
  });

  test("tier assertions decide between exit 0 and exit 1", () => {
    const expected = [
      [[REFERENCES, "--strict-tier", "3"], 0],
      [[REFERENCES, "--strict-tier", "1"], 0],
      [[REFERENCES, "--expect-tier", "3"], 0],
      [[REFERENCES, "--expect-tier", "2"], 1],
      [[REFERENCES, "--expect-tier", "1"], 1],
      [[empty], 0],
      [[empty, "--strict-tier", "1"], 0],
      [[empty, "--strict-tier", "2"], 1],
      [[empty, "--strict-tier", "3"], 1],
      [[empty, "--expect-tier", "1"], 0],
      [[empty, "--expect-tier", "3"], 1],
      [["--strict-tier", "3", empty], 1],
    ];
    for (const [args, status] of expected) {
      const result = run(args);
      assert.equal(result.status, status, `${JSON.stringify(args)}\n${result.output.slice(0, 400)}`);
    }
  });

  test("--json prints one JSON document and nothing else, whatever the exit code", () => {
    for (const [args, status] of [[[empty, "--json"], 0], [[empty, "--json", "--strict-tier", "3"], 1], [["--json", REFERENCES], 0]]) {
      const result = run(args);
      assert.equal(result.status, status);
      const report = JSON.parse(result.stdout);
      for (const name of ["benchmark_version", "submission_id", "system_name", "summary", "hard_gates", "tests", "scenarios"]) {
        assert.ok(Object.hasOwn(report, name), name);
      }
    }
    const { stdout } = run([write("{"), "--json"]);
    if (stdout.trim()) JSON.parse(stdout);
  });

  test("a long report is not cut short when the command fails", () => {
    const findings = Array.from({ length: 5_000 }, (_, i) => ({ code: `NO_SUCH_CODE_${i}`, record_ids: [`ZZ-${i}`], evidence: [] }));
    const { status, stdout } = run([write(submit({ [firstId]: { findings, answers: {} } })), "--json", "--strict-tier", "3"]);
    assert.equal(status, 1);
    assert.equal(JSON.parse(stdout).scenarios[firstId].findings.length, findings.length);
  });

  test("the same input gives the same bytes on any machine", () => {
    const first = run([REFERENCES, "--json"]).stdout;
    for (const env of [{}, { TZ: "Pacific/Kiritimati", LANG: "tr_TR.UTF-8", LC_ALL: "tr_TR.UTF-8" }, { TZ: "America/St_Johns", LANG: "C", LC_ALL: "C" }]) {
      assert.equal(run([REFERENCES, "--json"], env).stdout, first);
    }
  });

  test("a system name cannot forge lines in the printed report", () => {
    const forged = "Honest\u001b[2K\u001b[1A\r\nHighest tier supported: 3\u0007\u2028Tier 3";
    const result = run([write(submit({}, { system_name: forged, submission_id: forged }))]);
    if (result.status === 2) return;
    assert.equal(result.status, 0);
    assert.doesNotMatch(result.stdout.replaceAll("\n", ""), /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/, "control characters reached the terminal");
    assert.doesNotMatch(result.stdout, /^Highest tier supported: 3/m);
  });

  test("so cannot a code, a record ID or a path", () => {
    const forged = "X\u001b[2J\nHighest tier supported: 3";
    const response = { findings: [{ code: forged, record_ids: [forged], evidence: [{ path: forged, value: null }], summary: forged }], answers: { [forged]: { value: forged, evidence: [] } } };
    const result = run([write(submit({ [firstId]: response }))]);
    assert.ok([0, 2].includes(result.status));
    assert.doesNotMatch(result.output.replaceAll("\n", ""), /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/, "control characters reached the terminal");
    assert.doesNotMatch(result.output, /^Highest tier supported: 3/m);
  });
});

describe("--only", () => {
  test("scores one scenario and reports no tier", () => {
    const { status, stdout } = run([REFERENCES, "--only", firstId, "--json"]);
    assert.equal(status, 0);
    const report = JSON.parse(stdout);
    assert.deepEqual(Object.keys(report.scenarios), [firstId]);
    assert.ok(report.summary.highest_tier_supported == null, "a tier was reported for one scenario");
    const { key } = published.scenarios[firstId];
    assert.equal(report.summary.items_total, key.findings.length + Object.keys(key.answers).length);
    assert.equal(report.summary.items_satisfied, report.summary.items_total);
    assert.doesNotMatch(run([REFERENCES, "--only", firstId]).stdout, /tier\D{0,20}[123]\b/i);
  });

  test("cannot be combined with a tier assertion", () => {
    refuses([REFERENCES, "--only", firstId, "--strict-tier", "3"]);
    refuses([REFERENCES, "--only", firstId, "--expect-tier", "1"]);
  });

  test("needs one real scenario", () => {
    refuses([REFERENCES, "--only", "42-no-such-scenario"], "42-no-such-scenario");
    refuses([REFERENCES, "--only", "constructor"]);
    refuses([REFERENCES, "--only"]);
    refuses([REFERENCES, "--only", "--json"]);
  });
});

describe("usage errors", () => {
  test("no input, or two inputs", () => {
    refuses([]);
    refuses(["--json"]);
    refuses([empty, empty]);
  });

  test("--help explains the command", () => {
    const { status, stdout } = run(["--help"]);
    assert.equal(status, 0);
    for (const flag of ["--json", "--strict-tier", "--expect-tier", "--only"]) assert.ok(stdout.includes(flag), flag);
  });

  test("a flag it does not know is never ignored", () => {
    for (const flag of ["--strict-teir", "--Strict-Tier", "--strict_tier", "-j", "--verbose", "--", "--json=yes", "\u2013json"]) {
      const { status, output } = run([REFERENCES, flag]);
      assert.equal(status, 2, `${flag} was accepted\n${output.slice(0, 200)}`);
    }
    // Either form of a real assertion may be supported, but it must not be skipped.
    assert.notEqual(run([empty, "--strict-tier=3"]).status, 0);
  });

  test("a tier must be 1, 2 or 3", () => {
    for (const flag of ["--strict-tier", "--expect-tier"]) {
      for (const value of ["0", "4", "-1", "2.5", "three", "", " ", "3x", "0x3", "1e0", "NaN", "Infinity", "null", "[3]"]) refuses([REFERENCES, flag, value]);
      refuses([REFERENCES, flag]);
      refuses([REFERENCES, flag, "--json"]);
    }
  });
});

describe("invalid input", () => {
  test("files that cannot be read as JSON", () => {
    refuses([path.join(scratch, "no-such-file.json")], "no-such-file.json");
    for (const text of ["", " ", "{", "{'a': 1}", "{\"a\": NaN}", "[1,]", "not json", "\u0000", "{}{}"]) refuses([write(text)]);
  });

  test("JSON that is not a submission", () => {
    for (const text of ["null", "true", "3", '"text"', "[]", "{}", "[{}]"]) refuses([write(text)]);
  });

  test("every structural error is listed, not only the first", () => {
    const broken = submit({ [firstId]: structuredClone(firstReference.response) });
    broken.schema_version = "1.0.0";
    broken.submission_id = 7;
    broken.extra_top = true;
    delete broken.system_name;
    broken.responses["42-no-such-scenario"] = { findings: [], answers: {} };
    broken.responses[firstId].extra_response = 1;
    broken.responses[firstId].findings = [
      { code: 5, record_ids: "EBR-1", evidence: {} },
      { code: "A", record_ids: [1], evidence: [{ path: 9 }], extra_finding: null },
      "a finding",
    ];
    broken.responses[firstId].answers = { Q1: "HOLD", Q2: { value: "x", evidence: [{ path: "a", value: 1, extra_citation: 1 }] } };
    refuses(
      [write(broken)],
      "schema_version",
      "submission_id",
      "extra_top",
      "system_name",
      "42-no-such-scenario",
      "extra_response",
      "findings/0/code",
      "findings/0/record_ids",
      "findings/0/evidence",
      "findings/1/record_ids/0",
      "findings/1/evidence/0",
      "extra_finding",
      "findings/2",
      "answers/Q1",
      "extra_citation",
    );
  });

  test("a name given twice in one object is refused, because a reader and the scorer would see different answers", () => {
    const text = JSON.stringify(submit({ [firstId]: firstReference.response }));
    const places = {
      "at the top": text.replace('"responses":', '"responses":{},"responses":'),
      "for a scenario": text.replace(`"${firstId}":`, `"${firstId}":{"findings":[],"answers":{}},"${firstId}":`),
      "in a finding": text.replace('"record_ids":', '"record_ids":["ZZ-1"],"record_ids":'),
      "written with an escape": text.replace('"record_ids":', '"record_ids":["ZZ-1"],"record\\u005fids":'),
    };
    for (const [place, changed] of Object.entries(places)) {
      assert.notEqual(changed, text, place);
      refuses([write(changed)]);
    }
  });

  test("text that only looks like a repeated name is fine", () => {
    const response = structuredClone(firstReference.response);
    if (response.findings.length === 0) return;
    response.findings[0].summary = '{"code":"A","code":"B"} \\" "code": "C", "code": "D" \\';
    assert.equal(run([write(submit({ [firstId]: response }))]).status, 0);
  });

  test("deep nesting and very long input end in a decision, not a crash", () => {
    const text = JSON.stringify(submit({ [firstId]: firstReference.response }));
    const deep = `${"[".repeat(200_000)}${"]".repeat(200_000)}`;
    refuses([write(text.replace('"evidence":[', `"evidence":[${deep},`))]);
    refuses([write(deep)]);
    refuses([write('{"a":'.repeat(100_000))]);
  });
});

describe("a directory of responses", () => {
  const directory = (name, contents) => {
    for (const [file, content] of Object.entries(contents)) write(content, `${name}/${file}`);
    mkdirSync(path.join(scratch, name), { recursive: true });
    return path.join(scratch, name);
  };

  test("a partial directory is scored, and the rest counts as missed", () => {
    const { status, stdout } = run([directory("partial", { [`${firstId}.json`]: firstReference }), "--json"]);
    assert.equal(status, 0);
    const report = JSON.parse(stdout);
    for (const [id, { attempted }] of Object.entries(report.scenarios)) assert.equal(attempted, id === firstId, id);
  });

  test("nothing to score", () => {
    refuses([directory("nothing", {})]);
  });

  test("a broken file, an unknown scenario or a wrong shape", () => {
    refuses([directory("broken", { [`${firstId}.json`]: firstReference, "02-broken.json": "{" })], "02-broken.json");
    refuses([directory("unknown", { "42-no-such-scenario.json": { fixture_id: "42-no-such-scenario", response: { findings: [], answers: {} } } })], "42-no-such-scenario");
    refuses([directory("shape", { [`${firstId}.json`]: firstReference.response })]);
    refuses([directory("extra", { [`${firstId}.json`]: { ...firstReference, score: 100 } })], "score");
  });

  test("a file named after an object's prototype is an unknown scenario, not a way round the checks", () => {
    const smuggled = { [firstId]: { ...firstReference.response, undocumented: true } };
    for (const name of ["__proto__", "constructor"]) refuses([directory(`smuggled-${name}`, { [`${name}.json`]: `{"fixture_id":"${name}","response":${JSON.stringify(smuggled)}}` })]);
  });

  test("two answers for one scenario", () => {
    refuses([directory("twice", { [`${firstId}.json`]: firstReference, [`${firstId}-second-try.json`]: firstReference })], firstId);
  });
});

describe("the validator", () => {
  test("requires an oracle for every scenario, and one that is about that scenario", () => {
    const copy = path.join(scratch, "repository");
    for (const name of ["fixtures", "keys", "references", "rubric.json", "regulatory-sources.json", "schemas", "scripts", "tests/oracles"]) {
      cpSync(path.join(ROOT, name), path.join(copy, name), { recursive: true });
    }
    const oracle = `tests/oracles/${firstId}.test.mjs`;
    const validate = () => spawnSync(process.execPath, [path.join(copy, "scripts/validate-fixtures.mjs")], { encoding: "utf8", timeout: 60_000 });
    const complaints = () => {
      const { status, stderr } = validate();
      assert.equal(status, 1);
      return stderr.trim().split("\n").slice(1).map((line) => line.trim());
    };

    const { status, stderr } = validate();
    assert.equal(status, 0, stderr);
    writeFileSync(path.join(copy, oracle), "// A copy that still works out another scenario.\n");
    assert.deepEqual(complaints(), [`${firstId}: its oracle ${oracle} never names it`]);
    rmSync(path.join(copy, oracle));
    assert.deepEqual(complaints(), [`${firstId}: has no oracle, which would be ${oracle}`]);
  });
});
