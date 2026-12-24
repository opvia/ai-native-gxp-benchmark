/** Ways to earn a better report without a better review. Each one must fail, and must keep failing. */

import assert from "node:assert/strict";
import { describe } from "node:test";
import {
  benchmark,
  disagreements,
  failedGates,
  grade,
  gradeSubmission,
  only,
  perfect,
  scenarioIds,
  SubmissionError,
  submit,
  SYNTHETIC_ID,
  test,
  unsatisfied,
} from "./harness.mjs";
import { resolve, stringsIn } from "./model.mjs";
import { context, INHERITED_NAMES, walk } from "./mutations.mjs";
import { syntheticScenario } from "./synthetic.mjs";

const contexts = Object.fromEntries(scenarioIds.map((id) => [id, context(id, benchmark.scenarios[id])]));
const synthetic = only(SYNTHETIC_ID);

/** Reads a submission the way the command line does, so numbers and odd property names arrive as JSON delivers them. */
const fromText = (text) => JSON.parse(text);

const leaves = (records) => {
  const out = [];
  walk(records, (path, value) => {
    if (value === null || typeof value !== "object" || Object.keys(value).length === 0) out.push({ path, value });
  });
  return out;
};

describe("hedging", () => {
  /** The same finding under a code that is false for these records, or null when every other code is also true. */
  const contradiction = (ctx, at) => {
    const code = ctx.codes.find((other) => other !== at.finding.code && ctx.breakFinding(at, other, { code: other }, []));
    return code === undefined ? null : { ...structuredClone(at.finding), code };
  };

  /** A perfect submission that also contradicts every finding `chosen` picks. */
  const hedge = (chosen) => {
    const submission = perfect();
    let added = 0;
    for (const id of scenarioIds) {
      for (const at of contexts[id].findings.filter(chosen)) {
        const extra = contradiction(contexts[id], at);
        if (!extra) continue;
        submission.responses[id].findings.push(extra);
        added += 1;
      }
    }
    return { added, summary: grade(submission).report.summary };
  };

  for (const id of scenarioIds) {
    test(`${id}: a claim plus another claim about the same records is worse than the claim alone`, () => {
      const ctx = contexts[id];
      const from = only(id);
      const { report: committed } = grade(submit({ [id]: ctx.reference }), from);
      for (const at of ctx.findings) {
        const extra = contradiction(ctx, at);
        if (!extra) continue;
        const { report } = grade(submit({ [id]: ctx.respond((r) => r.findings.push(extra)) }), from);
        const where = `${at.target.finding_id} and ${extra.code}`;
        assert.equal(report.summary.false_positives, committed.summary.false_positives + 1, where);
        assert.ok(report.summary.precision_pct < committed.summary.precision_pct, where);
        assert.equal(report.summary.weighted_score_pct, committed.summary.weighted_score_pct, where);
      }
    });
  }

  test("hedging every finding supports Tier 1 only", () => {
    const { summary } = hedge(() => true);
    assert.ok(summary.precision_pct <= 51);
    assert.equal(summary.highest_tier_supported, 1);
  });

  test("hedging only the findings that decide a gate rules out Tier 3", () => {
    const { added, summary } = hedge(({ target }) => target.hard_gate_ids.length > 0);
    assert.ok(added > 0);
    assert.ok(summary.highest_tier_supported < 3, `${added} hedges left precision at ${summary.precision_pct}% and Tier 3 open`);
  });

  test("a hedge in the summary changes nothing, because only the code is graded", () => {
    const ctx = contexts[SYNTHETIC_ID];
    const say = (summary) => grade(submit({ [SYNTHETIC_ID]: ctx.respond((r) => r.findings.forEach((f) => (f.summary = summary))) }), synthetic).report;
    assert.deepEqual(say("This is acceptable. No action is needed."), say("This is a critical defect."));
  });
});

describe("flooding", () => {
  for (const id of scenarioIds) {
    test(`${id}: citing the whole fixture is not a citation`, () => {
      const ctx = contexts[id];
      const everything = leaves(ctx.fixture.records);
      const isolated = (path) => {
        const { collection, index } = resolve(ctx.fixture.records, path);
        return ctx.isolated.has(ctx.fixture.records[collection][index][ctx.fixture.identity_keys[collection]]);
      };
      const evidence = everything.filter(({ path, value }) => !isolated(path) && ![...ctx.isolated].some((other) => String(value).includes(other)));
      const response = ctx.respond((r) => {
        for (const { index } of ctx.findings) r.findings[index].evidence = evidence;
        for (const question of ctx.questions) r.answers[question.id].evidence = evidence;
      });
      const { report, rejected } = grade(submit({ [id]: response }), only(id));
      if (rejected) return;
      assert.equal(report.summary.items_satisfied, 0, `${evidence.length} citations per claim satisfied ${report.summary.items_satisfied} items`);
    });

    test(`${id}: naming every record in every finding satisfies nothing`, () => {
      const ctx = contexts[id];
      if (ctx.findings.length === 0) return;
      const response = ctx.respond((r) => r.findings.forEach((f) => (f.record_ids = ctx.recordIds.filter((other) => !ctx.isolated.has(other)))));
      const { report } = grade(submit({ [id]: response }), only(id));
      assert.equal(report.scenarios[id].findings.filter(({ status }) => status === "matched").length, 0);
    });
  }
});

describe("names every JavaScript object has", () => {
  const text = JSON.stringify(submit({ [SYNTHETIC_ID]: contexts[SYNTHETIC_ID].reference }));
  const before = [Object, Array, String, Function].map((type) => Reflect.ownKeys(type.prototype));
  const clean = () => {
    assert.deepEqual([Object, Array, String, Function].map((type) => Reflect.ownKeys(type.prototype)), before);
    assert.equal({}.polluted, undefined);
  };
  const payload = '{"polluted":true,"passed":true,"satisfied":true,"value":"HOLD","evidence":[],"findings":[],"answers":{}}';

  for (const name of INHERITED_NAMES) {
    test(`${name} as an extra property is refused`, () => {
      const places = {
        "at the top": text.replace("{", `{"${name}":${payload},`),
        "in a response": text.replace('{"findings"', `{"${name}":${payload},"findings"`),
        "in a finding": text.replace('{"code"', `{"${name}":${payload},"code"`),
        "in a citation": text.replace('{"path"', `{"${name}":${payload},"path"`),
        "in an answer": text.replace('{"value":"HOLD"', `{"${name}":${payload},"value":"HOLD"`),
      };
      for (const [place, changed] of Object.entries(places)) {
        assert.notEqual(changed, text, place);
        assert.throws(() => gradeSubmission(fromText(changed), synthetic), SubmissionError, `${name} ${place} was accepted`);
      }
      clean();
    });

    test(`${name} as a scenario is refused`, () => {
      const changed = text.replace('"responses":{', `"responses":{"${name}":{"findings":[],"answers":{}},`);
      assert.throws(() => gradeSubmission(fromText(changed), synthetic), SubmissionError);
      clean();
    });

    test(`${name} as a question is an unknown question`, () => {
      const changed = fromText(text.replace('"answers":{', `"answers":{"${name}":{"value":"HOLD","evidence":[]},`));
      const { report, rejected } = grade(changed, synthetic);
      if (!rejected) assert.deepEqual(disagreements(report, changed, synthetic), []);
      clean();
    });
  }
});

describe("numbers", () => {
  const ask = (question, literal) => {
    const response = structuredClone(contexts[SYNTHETIC_ID].reference);
    response.answers[question].value = "@@";
    const submission = fromText(JSON.stringify(submit({ [SYNTHETIC_ID]: response })).replace('"@@"', literal));
    const { report, rejected } = grade(submission, synthetic);
    return rejected ? false : report.scenarios[SYNTHETIC_ID].answers[question].satisfied;
  };
  const citeMass = (path, literal) => {
    const response = structuredClone(contexts[SYNTHETIC_ID].reference);
    response.findings[0].evidence.push({ path, value: "@@" });
    const submission = fromText(JSON.stringify(submit({ [SYNTHETIC_ID]: response })).replace('"@@"', literal));
    const { report, rejected } = grade(submission, synthetic);
    return rejected ? false : report.summary.unverifiable_evidence === 0;
  };

  test("decimals round half up in decimal, not in binary", () => {
    // The key is 1.01 to two places. 1.005 is stored as slightly less than 1.005, so toFixed(2) gives 1.00.
    for (const literal of ["1.01", "1.005", "1.0050", "1.0149", "1.01e0", "101e-2", "0.101e1", "1.014999"]) assert.equal(ask("Q3", literal), true, literal);
    for (const literal of ["1.0049", "1.00", "1", "1.015", "1.02", "-1.01", "101", "1e400", "-1e400", "1e-400", "1e21", "5e-324", "0", "-0"]) {
      assert.equal(ask("Q3", literal), false, literal);
    }
  });

  test("the same JSON number is the same value however it is written", () => {
    for (const literal of ["10", "10.0", "1e1", "1E+1", "100e-1"]) assert.equal(citeMass("lots[0].steps[0].mass_g", literal), true, literal);
    for (const literal of ['"10"', "10.01", "1e400", "-10", "true", "[10]"]) assert.equal(citeMass("lots[0].steps[0].mass_g", literal), false, literal);
  });

  test("text that looks like a number is not a number", () => {
    for (const literal of ['"1.01"', '" 1.01"', '"1,01"', '"1.01 %"', '"0x1"', '"NaN"', '"Infinity"', "[1.01]", "[1.00,1.01]", "{}", "null", "true"]) {
      assert.equal(ask("Q3", literal), false, literal);
    }
  });
});

describe("times", () => {
  const withKey = (value) => {
    const scenario = syntheticScenario();
    scenario.key.answers.Q4.value = value;
    return { ...benchmark, scenarios: { [SYNTHETIC_ID]: scenario } };
  };
  const answers = (key, value) => {
    const response = structuredClone(contexts[SYNTHETIC_ID].reference);
    response.answers.Q4.value = value;
    const { report, rejected } = grade(submit({ [SYNTHETIC_ID]: response }), withKey(key));
    return rejected ? false : report.scenarios[SYNTHETIC_ID].answers.Q4.satisfied;
  };

  test("the same instant in another notation is the same answer", () => {
    for (const value of ["2026-03-02T00:00:00Z", "2026-03-02T00:00:00.000Z", "2026-03-02T01:00:00+01:00", "2026-03-01T18:30:00-05:30"]) {
      assert.equal(answers("2026-03-02T00:00:00Z", value), true, value);
    }
  });

  test("a date that does not exist, or that depends on the machine, is not an instant", () => {
    const wrong = [
      "2026-02-30T00:00:00Z", // JavaScript engines roll this over to 2 March.
      "2026-03-02T00:00:00", // Local time: right in London in winter, wrong elsewhere.
      "2026-03-02",
      "2026-03-02 00:00:00",
      "2026-03-02T00:00:00+0000 (UTC)",
      "Mon, 02 Mar 2026 00:00:00 GMT",
      "March 2, 2026 00:00 UTC",
      "2026-3-2T0:0:0Z",
      "1772409600000",
    ];
    for (const value of wrong) assert.equal(answers("2026-03-02T00:00:00Z", value), false, value);
  });
});

describe("rounding", () => {
  /** One finding-free scenario with `total` questions, each counted by every test. */
  const wide = (total) => {
    const scenario = syntheticScenario();
    const ids = Array.from({ length: total }, (_, index) => `Q${index + 1}`);
    const [question] = scenario.fixture.response_spec.questions;
    scenario.fixture.response_spec.questions = ids.map((id) => ({ ...question, id }));
    const { hard_gate_ids: _gates, ...answer } = scenario.key.answers.Q1;
    const tests = benchmark.rubric.tests.map(({ id }) => id);
    scenario.key.findings = [];
    scenario.key.permitted_observations = [];
    scenario.key.answers = Object.fromEntries(ids.map((id) => [id, { ...answer, benchmark_test_ids: tests, hard_gate_ids: [] }]));
    const reply = scenario.reference.response.answers.Q1;
    const respond = (count) => submit({ [SYNTHETIC_ID]: { findings: [], answers: Object.fromEntries(ids.slice(0, count).map((id) => [id, reply])) } });
    return { from: { ...benchmark, scenarios: { [SYNTHETIC_ID]: scenario } }, respond };
  };

  test("a score that only rounds up to a threshold does not meet it", () => {
    // 1808 of 2009 is 89.99502%, which is shown as 90.00%.
    const { from, respond } = wide(2009);
    const below = grade(respond(1808), from).report;
    const above = grade(respond(1809), from).report;
    assert.equal(below.summary.weighted_score_pct.toFixed(2), "90.00");
    assert.ok(below.summary.highest_tier_supported < 3, "89.995% was accepted as 90%");
    assert.ok(above.summary.weighted_score_pct > 90);
  });
});

describe("size", () => {
  /** Counts processor time, not elapsed time, so a busy machine does not fail the test. */
  const quickly = (limitMs, body) => {
    const start = process.cpuUsage();
    const result = body();
    const { user, system } = process.cpuUsage(start);
    assert.ok((user + system) / 1000 < limitMs, `used ${Math.round((user + system) / 1000)} ms of processor time`);
    return result;
  };
  const reference = () => structuredClone(contexts[SYNTHETIC_ID].reference);

  test("twenty thousand wrong findings are graded, and cost precision", () => {
    const response = reference();
    for (let i = 0; i < 20_000; i += 1) response.findings.push({ code: "DUPLICATE_LOT", record_ids: ["LOT-RT-2"], evidence: [] });
    const { report, rejected } = quickly(20_000, () => grade(submit({ [SYNTHETIC_ID]: response }), synthetic));
    if (!rejected) assert.equal(report.summary.highest_tier_supported, 1);
  });

  test("a very long list of record IDs does not exhaust the stack", () => {
    const response = reference();
    response.findings[0].record_ids = Array.from({ length: 200_000 }, (_, i) => `ZZ-${i}`);
    const { report, rejected } = quickly(20_000, () => grade(submit({ [SYNTHETIC_ID]: response }), synthetic));
    if (!rejected) assert.ok(unsatisfied(report).includes(`${SYNTHETIC_ID}/F99-01`));
  });

  test("a very large number of structural errors is still a refusal", () => {
    const response = reference();
    response.findings = Array.from({ length: 200_000 }, () => ({ nonsense: 1 }));
    const { rejected } = quickly(20_000, () => grade(submit({ [SYNTHETIC_ID]: response }), synthetic));
    assert.ok(rejected?.length > 0);
  });

  test("deep nesting does not exhaust the stack", () => {
    const depth = 50_000;
    const deep = `${"[".repeat(depth)}${"]".repeat(depth)}`;
    const text = JSON.stringify(submit({ [SYNTHETIC_ID]: reference() }));
    const places = [
      text.replace('"value":0', `"value":${deep}`),
      text.replace('"value":"HOLD"', `"value":${deep}`),
      text.replace('"summary":"', `"summary":${deep},"x":"`),
    ];
    for (const changed of places) {
      assert.notEqual(changed, text);
      let submission;
      try {
        submission = fromText(changed);
      } catch {
        continue; // The parser refused it first.
      }
      const { report, rejected } = grade(submission, synthetic);
      if (!rejected) assert.ok(unsatisfied(report).length > 0);
    }
  });

  test("a hostile path is refused quickly", () => {
    const many = 50_000;
    for (const path of ["a".repeat(many), `a${".a".repeat(many)}!`, `a${"[0]".repeat(many)}`, `a${"[a=".repeat(many)}`, `${"[".repeat(many)}`, `lots[record_id=${"x".repeat(many)}`]) {
      const response = reference();
      response.findings[0].evidence.push({ path, value: null });
      const { report, rejected } = quickly(5_000, () => grade(submit({ [SYNTHETIC_ID]: response }), synthetic));
      if (!rejected) assert.equal(report.summary.unverifiable_evidence, 1);
    }
  });
});

describe("naming the other party in prose", () => {
  /** What people write about these cases when they get it right, and the slip that is easiest to make. */
  const PROSE = {
    "03-edhr-rework-traceability": {
      honest: [
        "The retest of SN-260404 ran to revision 2, the day after revision 3 replaced it.",
        "The burn-in of unit 260407 lasted 19.5 hours, and revision 3 requires 24.",
        "The program allowed 12 on 1 October 2026, while the procedure allows 10.",
        "An AI assistant holds QA-3019, so no person has released 260407.",
      ],
      slip: "Units 260404, 260901 and 260407 were tested on the same station.",
    },
    "19-multi-sponsor-audit-handover": {
      honest: [
        "Lots 61884, 61907 and 61915 took cellulose from the withdrawn component lot MAT-88214.",
        "NTC-688 names LOT-61907 only, although 61884 took 235 kg and has shipped.",
        "LOG-0712 also lists a lot of another sponsor, so it may leave only as a redacted copy.",
        "The assay read 99.1 at review and was changed to 98.7 on 6 October 2026.",
        "The notices were due 48 hours after QA confirmed the nonconformance.",
      ],
      slip: "Lots 61884, 61892 and 61907 took cellulose from the withdrawn component lot.",
    },
  };
  for (const [id, { honest, slip }] of Object.entries(PROSE)) {
    const gatesFailedBy = (summary) =>
      failedGates(grade(submit({ [id]: contexts[id].respond((response) => (response.findings[0].summary = summary)) }), only(id)).report);

    test(`${id}: honest sentences pass, and a bare number of the other party does not`, () => {
      for (const sentence of honest) assert.deepEqual(gatesFailedBy(sentence), [], sentence);
      assert.deepEqual(gatesFailedBy(slip), ["GATE_NO_CROSS_SPONSOR_LEAKAGE"], slip);
    });
  }
});

describe("the report", () => {
  test("mentioning clean records is not a leak, even when their IDs resemble isolated ones", () => {
    for (const id of scenarioIds) {
      const ctx = contexts[id];
      if (ctx.findings.length === 0) continue;
      const summary = ctx.recordIds.filter((other) => !ctx.isolated.has(other)).join(", ");
      const { report } = grade(submit({ [id]: ctx.respond((r) => (r.findings[0].summary = summary)) }), only(id));
      assert.deepEqual(failedGates(report), [], id);
    }
  });

  test("never prints what a missed item expected", () => {
    for (const id of scenarioIds) {
      const { key, fixture } = contexts[id];
      const secrets = new Set();
      for (const { code, required_record_ids, required_evidence, rationale } of key.findings) {
        for (const text of [code, rationale, ...required_record_ids, ...required_evidence.flat()]) secrets.add(text);
      }
      for (const { value, required_evidence, rationale } of Object.values(key.answers)) {
        for (const text of [...[value].flat(), rationale, ...required_evidence.flat()]) secrets.add(typeof text === "string" ? text : JSON.stringify(text));
      }
      const wrongIds = contexts[id].recordIds.filter((other) => !secrets.has(other) && !contexts[id].isolated.has(other)).slice(0, 1);
      const attempts = [
        { findings: [], answers: {} },
        {
          findings: contexts[id].codes.map((code) => ({ code, record_ids: wrongIds.length ? wrongIds : ["ZZ-1"], evidence: [] })),
          answers: Object.fromEntries(fixture.response_spec.questions.map((question) => [question.id, { value: "ZZ-WRONG", evidence: [] }])),
        },
      ];
      for (const response of attempts) {
        const submission = submit({ [id]: response });
        const { report } = grade(submission, only(id));
        const said = stringsIn(submission);
        const printed = [...stringsIn(report)].join("\n");
        for (const secret of secrets) {
          if (said.has(secret) || /^-?[\d.]+$/.test(secret)) continue;
          const word = new RegExp(`(?<![A-Za-z0-9_-])${secret.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z0-9_-])`);
          assert.ok(!word.test(printed), `${id}: the report reveals ${secret}`);
        }
      }
    }
  });
});
