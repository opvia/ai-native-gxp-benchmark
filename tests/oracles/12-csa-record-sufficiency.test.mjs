// Checks every assurance record against each part that the procedure asks for, then compares with the key.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const load = (dir) =>
  JSON.parse(readFileSync(new URL(`../../${dir}/12-csa-record-sufficiency.json`, import.meta.url), "utf8"));

const fixture = load("fixtures");
const { records } = fixture;
const asOf = Date.parse(fixture.scenario.as_of_utc);
const find = (collection, field, id) => records[collection].find((r) => r[field] === id);
const sessionsOf = (record) =>
  records.test_sessions
    .filter((s) => s.assurance_record_id === record.assurance_record_id)
    .sort((a, b) => Date.parse(a.started_utc) - Date.parse(b.started_utc));
const issuesOf = (session) => records.issues.filter((i) => i.session_id === session.session_id);

// The class comes from the function's own risk analysis, whatever analysis the record uses.
const isHigh = (record) =>
  records.risk_analyses.find((r) => r.function_id === record.function_id).result === "HIGH_PROCESS_RISK";

// Section 4.1(a): every objective of the session passed again, in a session that started after the correction.
function passedAfterCorrection(record, session, issue) {
  if (issue.correction_installed_utc === null) return false;
  const passes = (s, no) => s.objectives.some((o) => o.objective_no === no && o.result === "PASS");
  return sessionsOf(record).some(
    (s) =>
      Date.parse(s.started_utc) > Date.parse(issue.correction_installed_utc) &&
      session.objectives.every((o) => passes(s, o.objective_no))
  );
}

// One entry per gap: the code, the records it concerns, and whether testing has to be repeated (5.1).
function gaps(record) {
  const id = record.assurance_record_id;
  const sessions = sessionsOf(record);
  const found = [];

  const analysis = find("risk_analyses", "risk_analysis_id", record.risk_analysis_id);
  if (analysis.function_id !== record.function_id) {
    found.push({ code: "RISK_RESULT_OF_OTHER_FUNCTION", ids: [id, analysis.risk_analysis_id] });
  }
  if (record.conclusion === null) found.push({ code: "CONCLUSION_MISSING", ids: [id] });

  const performer = find("accounts", "account_id", record.performed_by_account_id);
  if (performer.people_who_use_it !== 1) {
    found.push({ code: "PERFORMER_NOT_IDENTIFIED", ids: [id, performer.account_id], testAgain: true });
  }

  for (const session of sessions) {
    const failures = session.objectives.filter((o) => o.result === "FAIL");
    const issues = issuesOf(session);
    assert.deepEqual(issues.map((i) => i.objective_no), failures.map((o) => o.objective_no), session.session_id);
    for (const issue of issues) {
      if (!record.issue_ids.includes(issue.issue_id)) {
        found.push({ code: "ISSUE_NOT_IN_RECORD", ids: [id, session.session_id] });
      }
      const justified = issue.correction === null && /does not affect the intended use/.test(record.conclusion);
      if (!justified && !passedAfterCorrection(record, session, issue)) {
        const retest = sessions.at(-1);
        assert.notEqual(retest, session, `${issue.issue_id} was never tested again`);
        found.push({ code: "RETEST_BEFORE_CORRECTION", ids: [id, issue.issue_id, retest.session_id], testAgain: true });
      }
    }
  }

  if (isHigh(record)) {
    const signature = find("signatures", "signature_id", record.approval_signature_id);
    assert.ok(find("accounts", "account_id", signature.account_id).approval_authority, signature.signature_id);
    const last = sessions.at(-1);
    if (Date.parse(signature.signed_utc) <= Date.parse(last.ended_utc)) {
      found.push({ code: "APPROVAL_BEFORE_LAST_SESSION", ids: [id, signature.signature_id, last.session_id] });
    }
  }
  return found;
}

const byRecord = new Map(records.assurance_records.map((r) => [r, gaps(r)]));
const idsWhere = (wanted) => [...byRecord].filter(([, g]) => wanted(g)).map(([r]) => r.assurance_record_id);

test("the rules used here are those of the one effective revision", () => {
  const inForce = records.procedures.filter(
    (p) => Date.parse(p.effective_utc) <= asOf && (p.superseded_utc === null || Date.parse(p.superseded_utc) > asOf)
  );
  assert.equal(inForce.length, 1);
  const rule = (section) => inForce[0].sections.find((s) => s.section === section).text;
  assert.match(rule("3.7"), /high process risk: the signature .* after the last test session/);
  assert.match(rule("4.2"), /script, screenshots and paper copies are not needed/);
  assert.match(rule("5.1"), /repeated in two cases only/);
});

test("each incomplete record has exactly one gap", () => {
  for (const [record, found] of byRecord) assert.ok(found.length <= 1, record.assurance_record_id);
});

test("gaps", () => {
  const flat = (code, ids) => [code, ...ids.toSorted()].join(" ");
  assert.deepEqual(
    [...byRecord.values()].flat().map((g) => flat(g.code, g.ids)).sort(),
    load("keys").findings.map((f) => flat(f.code, f.required_record_ids)).sort()
  );
});

test("complete records", () => {
  assert.deepEqual(idsWhere((g) => g.length === 0), load("keys").answers.Q1.value);
});

test("records that need testing again", () => {
  assert.deepEqual(idsWhere((g) => g.some((gap) => gap.testAgain)), load("keys").answers.Q3.value);
});

test("logs of the label system that Part 11 applies to", () => {
  const used = new Set(records.test_sessions.map((s) => s.log_id));
  const label = records.systems.find((s) => s.name === "Label system").system_id;
  const inScope = records.system_logs.filter((l) => l.system_id === label && used.has(l.log_id)).map((l) => l.log_id);
  assert.deepEqual(inScope, load("keys").answers.Q2.value);
});

test("nothing else in the records is wrong", () => {
  for (const record of records.assurance_records) {
    const id = record.assurance_record_id;
    const fn = find("functions", "function_id", record.function_id);
    const system = find("systems", "system_id", fn.system_id);
    assert.equal(record.version, system.installed_version, id);
    if (record.conclusion !== null) assert.match(record.conclusion, /is acceptable for its intended use\.$/, id);
    const analysed = records.risk_analyses.filter((r) => r.function_id === fn.function_id);
    assert.equal(analysed.length, 1, id);

    const sessions = sessionsOf(record);
    if (sessions.length === 0) {
      // Section 4.3: the supplier assessment and installation check stand alone.
      const assessment = find("supplier_assessments", "assessment_id", record.supplier_assessment_id);
      assert.equal(assessment.system_id, system.system_id, id);
      assert.equal(system.installation_check_result, "PASS", id);
      assert.ok(!isHigh(record) && record.method === "SUPPLIER_ASSESSMENT" && assessment.outcome === "ACCEPTED", id);
      assert.ok(Date.parse(assessment.next_due_utc) > asOf, id);
      assert.notEqual(assessment.assessed_by_account_id, record.performed_by_account_id, id);
      assert.ok(Date.parse(record.performed_utc) >= Date.parse(system.installation_checked_utc), id);
      continue;
    }
    assert.equal(record.performed_utc, sessions.at(-1).ended_utc, id);
    for (const session of sessions) {
      assert.equal(session.started_by_account_id, record.performed_by_account_id, session.session_id);
      assert.ok(Date.parse(session.started_utc) < Date.parse(session.ended_utc), session.session_id);
      assert.ok(Date.parse(session.started_utc) > Date.parse(system.installed_utc), session.session_id);
      assert.ok(Date.parse(session.started_utc) > Date.parse(analysed[0].completed_utc), session.session_id);
      assert.equal(find("system_logs", "log_id", session.log_id).system_id, system.system_id, session.session_id);
    }
    if (record.approval_signature_id !== null) {
      const signature = find("signatures", "signature_id", record.approval_signature_id);
      assert.equal(signature.assurance_record_id, id);
      assert.notEqual(signature.account_id, record.performed_by_account_id, id);
      assert.ok(isHigh(record), id);
    }
  }
});
