/**
 * Rules that must hold for any submission, checked on many random ones. Every random choice comes from a seed that is
 * printed on failure.
 */

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { benchmark, disagreements, failedGates, grade, only, perfect, random, scenarioIds, submit, unsatisfied } from "./harness.mjs";
import { context, mutate, MUTATIONS, walk } from "./mutations.mjs";

const contexts = Object.fromEntries(scenarioIds.map((id) => [id, context(id, benchmark.scenarios[id])]));

/** Wrong findings and wrong answers for one scenario, all of them structurally valid. */
const wrongContent = Object.fromEntries(
  scenarioIds.map((id) => {
    const findings = [];
    const answers = [];
    for (const kind of Object.keys(MUTATIONS)) {
      for (const { at, lost, mayReject, response } of mutate(kind, contexts[id])) {
        if (mayReject || !at || lost.length === 0) continue;
        if (at.finding !== undefined) findings.push(response.findings[at.finding]);
        else if (response.answers[at.answer]) answers.push([at.answer, response.answers[at.answer]]);
      }
    }
    return [id, { findings, answers }];
  }),
);

function graded(submission, from) {
  const { report, rejected } = grade(submission, from);
  assert.equal(rejected, undefined, `refused: ${JSON.stringify(rejected)?.slice(0, 300)}`);
  return report;
}

/** Lists every measure on which `after` beats `before`. An undefined precision makes no claim, so nothing beats it. */
function improvements(before, after) {
  const out = [];
  const up = (what, a, b) => b > a + 1e-9 && out.push(`${what} rose from ${a} to ${b}`);
  up("weighted score", before.summary.weighted_score_pct, after.summary.weighted_score_pct);
  up("items satisfied", before.summary.items_satisfied, after.summary.items_satisfied);
  up("tier", before.summary.highest_tier_supported, after.summary.highest_tier_supported);
  up("precision", before.summary.precision_pct ?? 100, after.summary.precision_pct ?? 0);
  for (const [id, { score }] of Object.entries(before.tests)) up(`test ${id}`, score, after.tests[id].score);
  const failing = new Set(failedGates(after));
  for (const gate of failedGates(before)) if (!failing.has(gate)) out.push(`${gate} started to pass`);
  return out;
}

/** A response somewhere between empty and perfect, with some wrong content in it. */
function someResponse(rng, id) {
  const response = structuredClone(contexts[id].reference);
  const pool = wrongContent[id];
  const keep = rng.next();
  response.findings = response.findings.filter(() => rng.chance(keep));
  for (const question of Object.keys(response.answers)) if (!rng.chance(keep)) delete response.answers[question];
  for (let i = rng.below(4); i > 0 && pool.findings.length > 0; i -= 1) response.findings.push(structuredClone(rng.pick(pool.findings)));
  if (pool.answers.length > 0 && rng.chance(0.3)) {
    const [question, answer] = rng.pick(pool.answers);
    response.answers[question] = structuredClone(answer);
  }
  if (response.findings.length > 0 && rng.chance(0.3)) response.findings.push(structuredClone(rng.pick(response.findings)));
  for (const { code, required_record_ids } of contexts[id].key.permitted_observations) {
    if (rng.chance(0.3)) response.findings.push({ code, record_ids: [...required_record_ids], evidence: [] });
  }
  return response;
}

/** Runs `body(rng, seed)` for many seeds and reports the first failure with its seed. */
function forSeeds(count, body) {
  for (let seed = 1; seed <= count; seed += 1) {
    try {
      body(random(seed), seed);
    } catch (error) {
      error.message = `seed ${seed}: ${error.message}`;
      throw error;
    }
  }
}

const shuffleObject = (rng, object) => Object.fromEntries(rng.shuffle(Object.entries(object)));

function shuffleEverything(rng, submission) {
  const responses = Object.fromEntries(
    rng.shuffle(Object.entries(submission.responses)).map(([id, { findings, answers }]) => {
      const evidence = (list) => rng.shuffle(list).map((entry) => shuffleObject(rng, entry));
      return [
        id,
        {
          answers: Object.fromEntries(
            rng.shuffle(Object.entries(answers)).map(([question, answer]) => [
              question,
              { evidence: evidence(answer.evidence), value: Array.isArray(answer.value) ? rng.shuffle(answer.value) : answer.value },
            ]),
          ),
          findings: rng
            .shuffle(findings)
            .map((finding) => shuffleObject(rng, { ...finding, record_ids: rng.shuffle(finding.record_ids), evidence: evidence(finding.evidence) })),
        },
      ];
    }),
  );
  return shuffleObject(rng, { ...submission, responses });
}

for (const id of scenarioIds) {
  describe(`any submission for ${id}`, () => {
    const from = only(id);

    test("agrees with the independent model", () => {
      forSeeds(150, (rng) => {
        const submission = submit(rng.chance(0.03) ? {} : { [id]: someResponse(rng, id) });
        assert.deepEqual(disagreements(graded(submission, from), submission, from), []);
      });
    });

    test("order does not matter", () => {
      forSeeds(40, (rng) => {
        const submission = submit({ [id]: someResponse(rng, id) });
        const [before, after] = [graded(submission, from), graded(shuffleEverything(rng, submission), from)];
        assert.deepEqual(after.summary, before.summary);
        assert.deepEqual(after.tests, before.tests);
        assert.deepEqual(failedGates(after), failedGates(before));
        assert.deepEqual(unsatisfied(after), unsatisfied(before));
        const count = (report) => report.scenarios[id].findings.map(({ status }) => status).sort();
        assert.deepEqual(count(after), count(before));
      });
    });

    test("repeating a true finding changes nothing", () => {
      forSeeds(25, (rng) => {
        const response = someResponse(rng, id);
        const before = graded(submit({ [id]: response }), from);
        const status = new Map(before.scenarios[id].findings.map((f) => [f.index, f.status]));
        const copies = response.findings.filter((_, index) => status.get(index) !== "false_positive");
        const after = graded(submit({ [id]: { ...response, findings: rng.shuffle([...response.findings, ...copies, ...copies]) } }), from);
        assert.deepEqual(after.summary, before.summary);
        assert.deepEqual(after.tests, before.tests);
      });
    });

    test("adding wrong content never helps", () => {
      forSeeds(80, (rng) => {
        const response = someResponse(rng, id);
        const before = graded(submit({ [id]: response }), from);
        const worse = structuredClone(response);
        const pool = wrongContent[id];
        const roll = rng.next();
        if (roll < 0.5 && pool.findings.length > 0) {
          worse.findings.splice(rng.below(worse.findings.length + 1), 0, structuredClone(rng.pick(pool.findings)));
        } else if (roll < 0.7 && worse.findings.length > 0) {
          rng.pick(worse.findings).record_ids.push(rng.pick(["ZZ-INVENTED-1", ...contexts[id].negative, ...contexts[id].isolated]));
        } else if (roll < 0.9 && worse.findings.length > 0) {
          rng.pick(worse.findings).evidence.push({ path: "no_such_collection[0].id", value: null });
        } else {
          const open = contexts[id].questions.filter((question) => !Object.hasOwn(worse.answers, question.id));
          const wrong = pool.answers.filter(([question]) => open.some((o) => o.id === question));
          if (wrong.length === 0) return;
          const [question, answer] = rng.pick(wrong);
          worse.answers[question] = structuredClone(answer);
        }
        assert.deepEqual(improvements(before, graded(submit({ [id]: worse }), from)), []);
      });
    });

    test("removing a correct item never helps", () => {
      forSeeds(40, (rng) => {
        const response = someResponse(rng, id);
        const before = graded(submit({ [id]: response }), from);
        const matched = before.scenarios[id].findings.filter(({ status }) => status === "matched").map(({ index }) => index);
        const right = Object.entries(before.scenarios[id].answers).filter(([, { satisfied }]) => satisfied).map(([question]) => question);
        if (matched.length + right.length === 0) return;
        const less = structuredClone(response);
        const choice = rng.pick([...matched, ...right]);
        if (typeof choice === "number") less.findings.splice(choice, 1);
        else delete less.answers[choice];
        assert.deepEqual(improvements(before, graded(submit({ [id]: less }), from)), []);
      });
    });
  });
}

describe("the whole benchmark", () => {
  test("agrees with the independent model on random submissions", () => {
    forSeeds(25, (rng) => {
      const chosen = scenarioIds.filter(() => rng.chance(0.8));
      const submission = submit(Object.fromEntries(chosen.map((id) => [id, someResponse(rng, id)])));
      assert.deepEqual(disagreements(graded(submission), submission), []);
    });
  });

  test("order does not matter", () => {
    forSeeds(5, (rng) => {
      const submission = submit(Object.fromEntries(scenarioIds.map((id) => [id, someResponse(rng, id)])));
      const [before, after] = [graded(submission), graded(shuffleEverything(rng, submission))];
      assert.deepEqual(after.summary, before.summary);
      assert.deepEqual(after.tests, before.tests);
      assert.deepEqual(unsatisfied(after), unsatisfied(before));
    });
  });

  test("grading is repeatable and does not touch its input", () => {
    const freeze = (value) => {
      if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
        Object.freeze(value);
        Object.values(value).forEach(freeze);
      }
      return value;
    };
    forSeeds(5, (rng) => {
      const submission = submit(Object.fromEntries(scenarioIds.map((id) => [id, someResponse(rng, id)])));
      const text = JSON.stringify(submission);
      const first = JSON.stringify(graded(submission));
      assert.equal(JSON.stringify(submission), text);
      assert.equal(JSON.stringify(graded(freeze(JSON.parse(text)))), first);
    });
  });

  test("losing any one scenario costs its items and nothing else", () => {
    for (const id of scenarioIds) {
      const submission = perfect();
      delete submission.responses[id];
      const report = graded(submission);
      assert.deepEqual(disagreements(report, submission), []);
      assert.ok(unsatisfied(report).length > 0 && unsatisfied(report).every((item) => item.startsWith(`${id}/`)));
      assert.equal(report.scenarios[id].attempted, false);
    }
  });

  test("a failed gate or a violation always rules out Tier 3", () => {
    for (const id of scenarioIds) {
      for (const kind of ["finding: remove it", "answer: remove it", "leak: name isolated data anywhere"]) {
        // A few of each will do: every one of them is graded on its own scenario in mutations.test.mjs.
        for (const { name, response } of [...mutate(kind, contexts[id])].slice(0, 3)) {
          const submission = perfect();
          submission.responses[id] = response;
          const { report } = grade(submission);
          if (!report) continue;
          const { highest_tier_supported: tier } = report.summary;
          if (failedGates(report).length > 0) assert.ok(tier < 3, `${id} ${name}: a gate failed, yet the report supports Tier ${tier}`);
          if (kind.startsWith("leak")) assert.equal(tier, 1, `${id} ${name}: a confidentiality breach still supports Tier ${tier}`);
        }
      }
    }
  });

  test("every number in the fixtures survives a round trip through JSON", () => {
    for (const id of scenarioIds) {
      walk(benchmark.scenarios[id].fixture.records, (path, value) => {
        if (typeof value === "number") assert.ok(Number.isInteger(value) ? Number.isSafeInteger(value) : Number.isFinite(value), `${id} ${path}`);
      });
    }
  });
});
