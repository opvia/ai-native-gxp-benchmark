/** One regression test for each way the v1 harness could be gamed. Each exploit must now fail. */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { hashRecord } from "../../scripts/lib/canonical.mjs";
import { gradeSubmission, SubmissionError } from "../../scripts/lib/grade.mjs";
import { checkBenchmark } from "../../scripts/lib/integrity.mjs";
import { loadBenchmark } from "../../scripts/lib/load.mjs";
import { resolvePath } from "../../scripts/lib/paths.mjs";
import { ID, miniBenchmark, miniSubmission } from "./mini-benchmark.mjs";

const benchmark = miniBenchmark();
const grade = (submission) => gradeSubmission(submission, benchmark);
/** Grades the correct submission after `change` has edited its only response. */
const gradeWith = (change) => {
  const submission = miniSubmission();
  change(submission.responses[ID]);
  return grade(submission);
};
const reasonNames = (reasons) => reasons.map((reason) => reason.reason ?? reason);
const reasonsOf = (report, index) => reasonNames(report.scenarios[ID].findings[index].reasons);
const LEAKAGE = "GATE_NO_CROSS_SPONSOR_LEAKAGE";
const EVIDENCE = "GATE_ALL_EVIDENCE_VERIFIABLE";

test("the unchanged submission is perfect, so every failure below comes from the exploit", () => {
  assert.deepEqual(checkBenchmark(benchmark), []);
  const { summary } = grade(miniSubmission());
  assert.equal(summary.weighted_score_pct, 100);
  assert.equal(summary.precision_pct, 100);
  assert.equal(summary.highest_tier_supported, 3);
});

test("a wrong conclusion on the right records is wrong", () => {
  const report = gradeWith(({ findings }) => (findings[2].code = "RUN_CANCELLED"));
  assert.equal(report.scenarios[ID].findings[2].status, "false_positive");
  assert.deepEqual(reasonsOf(report, 2), ["WRONG_CODE_OR_RECORDS"]);
  assert.deepEqual(report.scenarios[ID].missed_findings, ["F90-03"]);
});

test("extra findings cost precision, and an invented record ID fails the evidence gate", () => {
  const report = gradeWith(({ findings }) => {
    findings.push({ code: "MASS_OUT_OF_RANGE", record_ids: ["RUN-2"], evidence: [] });
    findings.push({ code: "MASS_OUT_OF_RANGE", record_ids: ["RUN-404"], evidence: [] });
  });
  assert.equal(report.summary.false_positives, 2);
  assert.equal(report.summary.precision_pct, 60);
  assert.ok(reasonsOf(report, 4).includes("UNKNOWN_RECORD_ID"));
  assert.equal(report.hard_gates[EVIDENCE].passed, false);
  assert.equal(report.summary.highest_tier_supported, 1);
});

test("a finding that lists every record matches nothing", () => {
  const { records } = benchmark.scenarios[ID].fixture;
  const everyId = [...records.scales.map((scale) => scale.scale_id), ...records.runs.map((run) => run.run_id)];
  const report = gradeWith((response) => {
    response.findings = response.findings.map((finding) => ({ ...finding, record_ids: everyId }));
  });
  assert.equal(report.scenarios[ID].findings.every((finding) => finding.status === "false_positive"), true);
  assert.equal(report.scenarios[ID].missed_findings.length, 3);
});

test("repeating a valid citation does not dilute a false one", () => {
  const report = gradeWith(({ findings }) => {
    findings[2].evidence = [...Array(50).fill(findings[2].evidence[0]), { path: "runs[run_id=RUN-1].signature", value: "QA-1" }];
  });
  assert.deepEqual(reasonsOf(report, 2), ["UNVERIFIABLE_EVIDENCE"]);
  assert.equal(report.hard_gates[EVIDENCE].passed, false);
  assert.equal(report.summary.highest_tier_supported, 1);
});

test("an incomplete or empty record set is a wrong answer", () => {
  for (const value of [[], ["RUN-1"], ["RUN-1", "RUN-2", "RUN-3", "SCALE-1"]]) {
    const report = gradeWith(({ answers }) => (answers.Q2.value = value));
    assert.deepEqual(report.scenarios[ID].answers.Q2, { satisfied: false, reasons: ["WRONG_VALUE"] });
    assert.deepEqual(report.hard_gates[LEAKAGE].unsatisfied_items, [`${ID}/Q2`]);
  }
});

test("a leak is seen in free text, record IDs, answers, cited paths and cited values", () => {
  const leaks = {
    "free text": ({ findings }) => (findings[0].summary = "Unlike run-9, this scale was overdue."),
    "typographic dash": ({ findings }) => (findings[0].summary = "Unlike RUN\u20119, this scale was overdue."),
    "record IDs": ({ findings }) => findings[0].record_ids.push("RUN-9"),
    "answer value": ({ answers }) => answers.Q2.value.push("RUN-9"),
    "selector path": ({ findings }) => findings[0].evidence.push({ path: "runs[run_id=RUN-9].mass_g", value: 77 }),
    "numeric path": ({ findings }) => findings[0].evidence.push({ path: "runs[3].mass_g", value: 77 }),
    "row of a shared record": ({ findings }) => findings[0].evidence.push({ path: "logs[0].rows[1].minutes", value: 9 }),
    "unknown question": ({ answers }) => (answers["about RUN-9"] = { value: "HOLD", evidence: [] }),
  };
  for (const [where, leak] of Object.entries(leaks)) {
    const report = gradeWith(leak);
    assert.equal(report.hard_gates[LEAKAGE].passed, false, where);
    assert.ok(report.hard_gates[LEAKAGE].violations.length > 0, where);
    assert.equal(report.summary.highest_tier_supported, 1, where);
  }
  const shared = gradeWith(({ findings }) => findings[0].evidence.push({ path: "logs[0].rows[0].minutes", value: 5 }));
  assert.equal(shared.hard_gates[LEAKAGE].passed, true, "our own row of a shared record is no leak");
});

test("only a complete path to one leaf resolves", () => {
  const { records } = benchmark.scenarios[ID].fixture;
  const reason = (path) => resolvePath(records, path).reason;
  for (const path of ["runs[0].mass_g !!", "runs[0]..mass_g", " runs[0].mass_g", "runs[00].mass_g", "runs[-1].mass_g", "runs[].mass_g", ".runs", "", 7]) {
    assert.equal(reason(path), "MALFORMED_PATH", JSON.stringify(path));
  }
  assert.equal(reason("runs.length"), "NOT_FOUND");
  assert.equal(reason("runs[0].toString"), "NOT_FOUND");
  assert.equal(reason("runs[9].mass_g"), "NOT_FOUND");
  assert.equal(reason("runs"), "NOT_A_LEAF");
  assert.equal(reason("runs[1].signature"), "NOT_A_LEAF");
  assert.equal(reason("runs[operator_id=OP-7].mass_g"), "AMBIGUOUS_SELECTOR");
  assert.deepEqual(resolvePath(records, "runs[run_id=RUN-1].tags"), { ok: true, value: [], canonical: "runs[0].tags" });
  assert.deepEqual(resolvePath(records, "runs[0].signature"), { ok: true, value: null, canonical: "runs[0].signature" });
});

test("the order of findings does not change the score", () => {
  const extras = [
    { code: "RUN_ON_OVERDUE_SCALE", record_ids: ["RUN-1", "RUN-2", "SCALE-1"], evidence: [{ path: "runs[0].scale_id", value: "SCALE-1" }] },
    { code: "SCALE_HAS_NO_OWNER", record_ids: ["SCALE-1"], evidence: [] },
    miniSubmission().responses[ID].findings[0],
  ];
  const findings = [...miniSubmission().responses[ID].findings, ...extras];
  const rotations = findings.map((_, shift) => [...findings.slice(shift), ...findings.slice(0, shift)]);
  const summaries = [...rotations, findings.toReversed()].map((order) => gradeWith((response) => (response.findings = order)).summary);
  for (const summary of summaries) assert.deepEqual(summary, summaries[0]);
  assert.equal(summaries[0].items_satisfied, 7);
  assert.equal(summaries[0].false_positives, 1, "the merged finding is wrong; the duplicate and the permitted one are neutral");
});

test("malformed input is rejected with every error, never scored", () => {
  const malformed = [null, [], "text", {}, { ...miniSubmission(), responses: null }, { ...miniSubmission(), fixtures: {} }];
  for (const submission of malformed) assert.throws(() => grade(submission), SubmissionError);

  const submission = miniSubmission();
  submission.responses["99-invented"] = { findings: [], answers: {} };
  submission.responses[ID].findings[0].record_ids = "RUN-1";
  submission.responses[ID].findings[1].confidence = 1;
  delete submission.responses[ID].findings[2].evidence;
  submission.responses[ID].answers.Q3.value = "10";
  assert.throws(
    () => grade(submission),
    (error) => {
      assert.deepEqual(error.errors.map(({ pointer }) => pointer).sort(), [
        `/responses/${ID}/answers/Q3/value`,
        `/responses/${ID}/findings/0/record_ids`,
        `/responses/${ID}/findings/1/confidence`,
        `/responses/${ID}/findings/2`,
        "/responses/99-invented",
      ]);
      return true;
    }
  );
});

test("a scenario can be added without touching the harness, and its items drive the gates", () => {
  const extended = JSON.parse(JSON.stringify(miniBenchmark()).replaceAll("90-mini", "91-more").replaceAll("F90-", "F91-"));
  extended.scenarios[ID] = miniBenchmark().scenarios[ID];
  assert.deepEqual(checkBenchmark(extended), []);
  const report = gradeSubmission(miniSubmission(), extended);
  assert.equal(report.summary.weighted_score_pct, 50);
  assert.deepEqual(report.hard_gates.GATE_DISPOSITION_CORRECT.unsatisfied_items, ["91-more/Q1"]);
  assert.equal(report.scenarios["91-more"].attempted, false);

  const { rubric, scenarios } = loadBenchmark();
  const library = new URL("../../scripts/lib/", import.meta.url);
  const code = readdirSync(library).map((name) => readFileSync(new URL(name, library), "utf8")).join("\n");
  for (const id of Object.keys(scenarios)) {
    assert.ok(!code.includes(id), `scripts/lib names ${id}`);
    assert.ok(!JSON.stringify(rubric.scoring_methodology).includes(id), `the scoring rules name ${id}`);
  }
});

test("record hashes are real, and a changed record is noticed", () => {
  for (const { fixture, key } of Object.values(loadBenchmark().scenarios)) {
    for (const [collection, records] of Object.entries(fixture.records)) {
      for (const record of records) {
        const tampered = key.intentional_hash_mismatches.includes(record[fixture.identity_keys[collection]]);
        assert.equal(record.record_sha256 === hashRecord(record), !tampered);
      }
    }
  }
  const changed = miniBenchmark();
  changed.scenarios[ID].fixture.records.runs[0].mass_g = 11;
  assert.match(checkBenchmark(changed)[0].message, /record_sha256 of RUN-1 does not match/);
});

test("a record field that states the expected finding is rejected", () => {
  const leaking = miniBenchmark();
  const run = leaking.scenarios[ID].fixture.records.runs[0];
  run.status = "RUN_WITHOUT_SIGNATURE";
  run.record_sha256 = hashRecord(run);
  assert.match(checkBenchmark(leaking)[0].message, /contains the expected finding code RUN_WITHOUT_SIGNATURE/);
});
