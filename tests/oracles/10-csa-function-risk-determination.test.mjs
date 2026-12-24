// Applies the site procedure to the raw records, then compares the result with the key.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const load = (dir) =>
  JSON.parse(readFileSync(new URL(`../../${dir}/10-csa-function-risk-determination.json`, import.meta.url), "utf8"));

const fixture = load("fixtures");
const asOf = Date.parse(fixture.scenario.as_of_utc);
const effective = (at, from, until) => Date.parse(from) <= at && (until === null || Date.parse(until) > at);

// Section 4.3: one entry per condition that the check does not meet.
function failedConditions(records, fn, system, check) {
  const instruction = records.check_instructions.find((i) => i.instruction_id === check.instruction_id);
  const source = records.reference_sources.find((s) => s.source_id === check.compares_with_source_id);
  const step = records.process_steps.find((s) => s.step_id === check.step_id);
  const acts = records.process_steps.find((s) => s.step_id === fn.acts_at_step_id);
  const deadlineName = step.process === "NONCONFORMANCE" ? "Close the nonconformance" : "Ship";
  const deadline = records.process_steps.find((s) => s.name === deadlineName);
  assert.equal(deadline.process, step.process);
  assert.ok(acts.process === step.process && acts.sequence < step.sequence, `${check.check_id} is not downstream`);

  const failed = [];
  if (check.quantity_checked < check.quantity_handled) failed.push("CHECK_ON_SAMPLE_ONLY");
  if (check.examines_risk_item_id !== fn.affects_risk_item_id) failed.push("CHECK_ON_OTHER_ITEM");
  if (source.written_by === fn.function_id) failed.push("CHECK_AGAINST_OWN_OUTPUT");
  if (step.sequence >= deadline.sequence) failed.push("CHECK_TOO_LATE");
  const live = Date.parse(system.go_live_utc);
  if (!effective(live, instruction.effective_from_utc, instruction.effective_until_utc)) failed.push("CHECK_INSTRUCTION_NOT_EFFECTIVE");
  return failed;
}

// Section 5.5: the three conditions for relying on the supplier alone.
function supplierRouteOpen(records, fn, system) {
  const assessment = records.supplier_assessments.find((a) => a.system_id === system.system_id);
  const summary = records.supplier_test_summaries.find((s) => s.module === fn.module && s.system_id === system.system_id);
  return (
    fn.configuration === "AS_SUPPLIED" &&
    assessment.outcome === "ACCEPTED" &&
    effective(asOf, assessment.completed_utc, assessment.next_due_utc) &&
    summary?.version_tested === system.installed_version &&
    summary.cases_passed === summary.cases_run
  );
}

function solve(records) {
  const uncreditable = [];
  const credited = [];
  const routes = [];
  for (const fn of records.functions) {
    const system = records.systems.find((s) => s.system_id === fn.system_id);
    const riskItem = records.risk_items.find((r) => r.risk_item_id === fn.affects_risk_item_id);
    const check = records.downstream_checks.find((c) => c.check_id === fn.named_check_id);

    let checkCredited = false;
    if (check) {
      const failed = failedConditions(records, fn, system, check);
      // More than one failed condition would leave the finding code open to argument.
      assert.ok(failed.length <= 1, `${check.check_id} fails ${failed.join(" and ")}`);
      checkCredited = failed.length === 0;
      if (checkCredited) credited.push(check.check_id);
      else {
        const ids = [fn.function_id, check.check_id];
        if (failed[0] === "CHECK_INSTRUCTION_NOT_EFFECTIVE") ids.push(check.instruction_id);
        uncreditable.push([failed[0], ...ids.sort()]);
      }
    }

    if (system.runs_on === "Finished AP-20 pump") routes.push("OUTSIDE_DEVICE_SOFTWARE");
    else if (["Payroll", "Accounting", "Email"].includes(fn.business_process)) routes.push("OUTSIDE_GENERAL_BUSINESS");
    else if (riskItem.severity >= 2 && !checkCredited) routes.push(riskItem.severity >= 4 ? "HIGH_ROUTE_A" : "HIGH_ROUTE_B");
    else routes.push(supplierRouteOpen(records, fn, system) ? "NOT_HIGH_ROUTE_D" : "NOT_HIGH_ROUTE_C");
  }
  return { uncreditable: uncreditable.sort(), credited, routes };
}

const solved = solve(fixture.records);

test("the rules used here are those of the one effective revision", () => {
  const inForce = fixture.records.procedures.filter((p) => effective(asOf, p.effective_utc, p.superseded_utc));
  assert.equal(inForce.length, 1);
  const rule = (section) => inForce[0].sections.find((s) => s.section === section).text;
  assert.match(rule("1.1"), /payroll, accounting and email, are outside/);
  assert.match(rule("4.2"), /severity 2 or higher and no downstream check is credited/);
  assert.match(rule("5.2"), /high process risk, severity 4 or 5/);
  assert.match(rule("5.3"), /high process risk, severity 2 or 3/);
  assert.match(rule("5.5"), /used as supplied\. .* current\. .* at the installed version/);
});

test("named checks that cannot be credited", () => {
  const expected = load("keys").findings.map((f) => [f.code, ...f.required_record_ids.toSorted()]).sort();
  assert.deepEqual(solved.uncreditable, expected);
});

test("checks that can be credited are the negative controls", () => {
  assert.deepEqual(solved.credited, load("keys").negative_controls.map((c) => c.record_id));
});

test("process risk class and route of every function", () => {
  const { answers } = load("keys");
  const asked = fixture.response_spec.questions.map((q) => {
    const fn = fixture.records.functions.find((f) => q.prompt.startsWith(`${f.function_id}, `));
    return [q.id, fixture.records.functions.indexOf(fn)];
  });
  assert.equal(new Set(asked.map(([, i]) => i)).size, fixture.records.functions.length);
  for (const [id, i] of asked) assert.equal(solved.routes[i], answers[id].value, id);
});

test("neither pilot failures nor the class of the pump decides a class", () => {
  const flat = structuredClone(fixture.records);
  for (const fn of flat.functions) fn.pilot_failures = 0;
  for (const check of flat.downstream_checks) check.pilot_failures_caught = 0;
  assert.deepEqual(solve(flat), solved);
  // No check let a pilot failure through, so CHECK_MISSED_PILOT_FAILURE is never true.
  for (const fn of fixture.records.functions) {
    const check = fixture.records.downstream_checks.find((c) => c.check_id === fn.named_check_id);
    if (check) assert.equal(check.pilot_failures_caught, fn.pilot_failures, fn.function_id);
  }
});
