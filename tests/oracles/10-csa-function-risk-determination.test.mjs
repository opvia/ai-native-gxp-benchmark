// Applies the site procedure to every function in the register, and to every check that the team has named.
import assert from "node:assert/strict";
import { prove } from "../prove.mjs";

const at = (utc) => Date.parse(utc);
const isEffective = (when, from, until) => at(from) <= when && (until === null || when < at(until));

/** Every condition that section 4.3 can set, as the procedure words it, and the code for a check that fails it. */
const CONDITIONS = [
  {
    wording: "It is made on every unit, container or record that the function handles.",
    code: "CHECK_ON_SAMPLE_ONLY",
    isMet: ({ check }) => check.quantity_checked === check.quantity_handled,
  },
  {
    wording: "It examines the risk item that the failure affects.",
    code: "CHECK_ON_OTHER_ITEM",
    isMet: ({ fn, check }) => check.examines_risk_item_id === fn.affects_risk_item_id,
  },
  {
    wording: "It compares that item with a source that the function does not write.",
    code: "CHECK_AGAINST_OWN_OUTPUT",
    isMet: ({ fn, source }) => source.written_by !== fn.function_id,
  },
  {
    wording:
      "It is made after the function has acted and before the pump ships. For a nonconformance on pumps that have already shipped, it is made before the nonconformance is closed.",
    code: "CHECK_TOO_LATE",
    isMet: ({ madeAt, deadline }) => madeAt.sequence < deadline.sequence,
  },
  {
    wording: "The instruction that requires it is effective once the system is live.",
    code: "CHECK_INSTRUCTION_NOT_EFFECTIVE",
    isMet: ({ instruction, system }) => isEffective(at(system.go_live_utc), instruction.effective_from_utc, instruction.effective_until_utc),
  },
  {
    wording: "In the pilot it caught every failure that the function made.",
    code: "CHECK_MISSED_PILOT_FAILURE",
    isMet: ({ fn, check }) => check.pilot_failures_caught === fn.pilot_failures,
  },
];

/** The step that a check has to precede, for each process. */
const DEADLINES = { PUMP_BUILD: "Ship", NONCONFORMANCE: "Close the nonconformance" };

/** What the one revision in force on the as-of date asks for. Every limit comes from its text. */
function rulesOf({ scenario, records }) {
  const [procedure, ...others] = records.procedures.filter((p) => isEffective(at(scenario.as_of_utc), p.effective_utc, p.superseded_utc));
  assert.deepEqual(others, []);
  const read = (section, pattern) => {
    const { text } = procedure.sections.find((entry) => entry.section === section);
    assert.match(text, pattern);
    return text.match(pattern).slice(1);
  };

  const [count, list] = read("4.3", /^A downstream check is credited when all (\w+) of these are true, and not otherwise\. \(a\) (.+)$/);
  const wordings = list.split(/ \([b-z]\) /);
  const conditions = CONDITIONS.filter(({ wording }) => wordings.includes(wording));
  assert.equal(conditions.length, wordings.length, "the procedure sets a condition that this test does not know");
  assert.equal({ five: 5, six: 6 }[count], wordings.length);

  read("1.2", /part of the finished pump is outside this procedure/);
  read("5.5", /used as supplied\. The supplier assessment is current\. The supplier has tested the function's module at the installed version\.$/);
  const [business] = read("1.1", /such as ([a-z, ]+), are outside it/);
  const [highFrom] = read("4.2", /has severity (\d) or higher and no downstream check is credited/);
  const severities = (section) => read(section, /high process risk, severity (\d) or (\d)\./).map(Number);
  return {
    conditions,
    generalBusiness: business.split(/, | and /),
    highFrom: Number(highFrom),
    routeA: severities("5.2"),
    routeB: severities("5.3"),
  };
}

/** What the procedure makes of every function, and of the check that the team has named for it. */
function review({ scenario, records }) {
  const rules = rulesOf({ scenario, records });
  const find = (collection, field, id) => records[collection].find((row) => row[field] === id);

  const failedConditions = (fn, system, check) => {
    const madeAt = find("process_steps", "step_id", check.step_id);
    const facts = {
      fn, system, check, madeAt,
      deadline: records.process_steps.find((step) => step.process === madeAt.process && step.name === DEADLINES[madeAt.process]),
      source: find("reference_sources", "source_id", check.compares_with_source_id),
      instruction: find("check_instructions", "instruction_id", check.instruction_id),
    };
    return rules.conditions.filter(({ isMet }) => !isMet(facts));
  };

  // Section 5.5: the three conditions for relying on the supplier alone.
  const supplierIsEnough = (fn, system) => {
    const assessment = find("supplier_assessments", "system_id", system.system_id);
    const summary = records.supplier_test_summaries.find((s) => s.system_id === system.system_id && s.module === fn.module);
    return (
      fn.configuration === "AS_SUPPLIED" &&
      assessment.outcome === "ACCEPTED" &&
      isEffective(at(scenario.as_of_utc), assessment.completed_utc, assessment.next_due_utc) &&
      summary?.version_tested === system.installed_version
    );
  };

  return records.functions.map((fn) => {
    const system = find("systems", "system_id", fn.system_id);
    const check = find("downstream_checks", "check_id", fn.named_check_id);
    const failed = check ? failedConditions(fn, system, check) : [];
    const answer = () => {
      if (/^Finished .*pump$/.test(system.runs_on)) return "OUTSIDE_DEVICE_SOFTWARE";
      if (rules.generalBusiness.includes(fn.business_process.toLowerCase())) return "OUTSIDE_GENERAL_BUSINESS";
      const { severity } = find("risk_items", "risk_item_id", fn.affects_risk_item_id);
      const isCredited = check !== undefined && failed.length === 0;
      if (severity < rules.highFrom || isCredited) return supplierIsEnough(fn, system) ? "NOT_HIGH_ROUTE_D" : "NOT_HIGH_ROUTE_C";
      if (rules.routeA.includes(severity)) return "HIGH_ROUTE_A";
      assert.ok(rules.routeB.includes(severity), fn.function_id);
      return "HIGH_ROUTE_B";
    };
    return { fn, system, check, failed, answer: answer() };
  });
}

const solve = (fixture) => {
  const reviewed = review(fixture);
  const about = ({ prompt }) => reviewed.find(({ fn }) => prompt.startsWith(`${fn.function_id}, ${fn.name}: `));
  return {
    findings: reviewed.flatMap(({ fn, check, failed }) =>
      failed.map(({ code }) => ({
        code,
        record_ids: [fn.function_id, check.check_id, ...(code === "CHECK_INSTRUCTION_NOT_EFFECTIVE" ? [check.instruction_id] : [])],
      }))
    ),
    answers: Object.fromEntries(fixture.response_spec.questions.map((question) => [question.id, about(question).answer])),
  };
};

prove("10-csa-function-risk-determination", solve, {
  "a check fails one condition at most, so only one code fits it": (fixture) => {
    for (const { check, failed } of review(fixture)) assert.ok(failed.length <= 1, check?.check_id);
  },

  "every function has a question, and every check belongs to one function": ({ response_spec: { questions }, records }) => {
    const sorted = (values) => values.filter((value) => value !== null).sort();
    assert.deepEqual(sorted(questions.map(({ prompt }) => prompt.split(", ")[0])), sorted(records.functions.map((fn) => fn.function_id)));
    assert.deepEqual(sorted(records.functions.map((fn) => fn.named_check_id)), sorted(records.downstream_checks.map((check) => check.check_id)));
  },

  "how often a function failed decides nothing, only whether its check caught it": (fixture, solved) => {
    const { records } = structuredClone(fixture);
    for (const fn of records.functions) fn.pilot_failures *= 10;
    for (const check of records.downstream_checks) check.pilot_failures_caught *= 10;
    assert.deepEqual(solve({ ...fixture, records }), solved);
  },

  "nothing else in the records is wrong": (fixture) => {
    const { scenario, records } = fixture;
    const asOf = at(scenario.as_of_utc);
    const step = (id) => records.process_steps.find((row) => row.step_id === id);
    for (const { fn, system, check } of review(fixture)) {
      assert.equal(fn.pilot_failures > 0, fn.pilot_failure_follow_up !== null, fn.function_id);
      if (system.go_live_utc !== null) assert.ok(at(system.installed_utc) < asOf && asOf < at(system.go_live_utc), system.system_id);
      if (!check) continue;
      const [acts, made] = [step(fn.acts_at_step_id), step(check.step_id)];
      assert.ok(acts.process === made.process && acts.sequence < made.sequence, `${check.check_id} is not downstream`);
      assert.ok(check.quantity_checked <= check.quantity_handled, check.check_id);
      assert.ok(check.pilot_failures_caught <= fn.pilot_failures, check.check_id);
    }
    // Every instruction is effective today, so only the go-live date can rule one out.
    for (const row of records.check_instructions) assert.ok(isEffective(asOf, row.effective_from_utc, row.effective_until_utc), row.instruction_id);
    for (const row of records.supplier_test_summaries) assert.equal(row.cases_passed, row.cases_run, row.summary_id);
    const [{ severity_scale: scale }] = records.risk_files;
    for (const row of records.risk_items) assert.ok(scale.some(({ severity }) => severity === row.severity), row.risk_item_id);
  },
});
