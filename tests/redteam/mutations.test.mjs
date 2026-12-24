/** Changes one thing at a time in every reference response and checks the exact consequence. */

import assert from "node:assert/strict";
import { describe } from "node:test";
import { benchmark, disagreements, grade, only, perfect, reasonNames, scenarioIds, submit, test, unsatisfied } from "./harness.mjs";
import { context, mutate, MUTATIONS } from "./mutations.mjs";

/** Returns what is wrong with the way the harness graded one mutation, or null. */
function check(id, from, baseline, mutation) {
  const submission = submit({ [id]: mutation.response });
  const { report, rejected } = grade(submission, from);
  if (rejected) return mutation.mayReject ? null : `refused as invalid: ${JSON.stringify(rejected).slice(0, 200)}`;

  const wrong = [];
  const expect = (what, actual, expected) => {
    if (JSON.stringify(actual) !== JSON.stringify(expected)) wrong.push(`${what} ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
  };
  expect("lost", unsatisfied(report), mutation.lost.map((item) => `${id}/${item}`).sort());
  expect("false positives", report.summary.false_positives, baseline.summary.false_positives + mutation.falsePositives);
  expect("unverifiable", report.summary.unverifiable_evidence, mutation.unverifiable ?? 0);
  expect(
    "violated gates",
    Object.entries(report.hard_gates).filter(([, gate]) => gate.violations.length > 0).map(([gate]) => gate).sort(),
    [...mutation.breaches].sort(),
  );
  if (mutation.at) {
    const { finding, answer } = mutation.at;
    const place = finding === undefined ? report.scenarios[id].answers[answer] : report.scenarios[id].findings.find((f) => f.index === finding);
    const names = reasonNames(place?.reasons ?? []);
    if (!names.some((name) => mutation.reasons.includes(name))) wrong.push(`reasons ${JSON.stringify(names)}, expected one of ${mutation.reasons}`);
  }
  wrong.push(...disagreements(report, submission, from).map((line) => `model disagrees on ${line}`));
  return wrong.length > 0 ? wrong.join("; ") : null;
}

test("the reference responses satisfy everything and support Tier 3", () => {
  const { report, rejected } = grade(perfect());
  assert.equal(rejected, undefined);
  assert.deepEqual(disagreements(report, perfect()), []);
  assert.deepEqual(unsatisfied(report), []);
  assert.equal(report.summary.weighted_score_pct, 100);
  assert.equal(report.summary.precision_pct, 100);
  assert.equal(report.summary.false_positives, 0);
  assert.equal(report.summary.hard_gates_passed, report.summary.hard_gates_total);
  assert.equal(report.summary.highest_tier_supported, 3);
});

for (const id of scenarioIds) {
  describe(`one change at a time in ${id}`, () => {
    const from = only(id);
    const ctx = context(id, benchmark.scenarios[id]);
    const { report: baseline } = grade(submit({ [id]: ctx.reference }), from);

    test("every expected finding has exactly one reference finding", () => {
      assert.deepEqual(
        ctx.findings.map(({ target }) => target.finding_id).sort(),
        ctx.key.findings.map(({ finding_id }) => finding_id).sort(),
      );
    });

    for (const kind of Object.keys(MUTATIONS)) {
      test(kind, () => {
        const problems = [];
        let tried = 0;
        for (const mutation of mutate(kind, ctx)) {
          tried += 1;
          const problem = check(id, from, baseline, mutation);
          if (problem) problems.push(`${mutation.name}: ${problem}`);
        }
        assert.ok(problems.length === 0, `${problems.length} of ${tried} changes were graded wrongly:\n  ${problems.slice(0, 12).join("\n  ")}`);
      });
    }
  });
}

test("the synthetic scenario exercises every kind of change", () => {
  const ctx = context(scenarioIds.at(-1), benchmark.scenarios[scenarioIds.at(-1)]);
  const idle = Object.keys(MUTATIONS).filter((kind) => mutate(kind, ctx).next().done);
  assert.deepEqual(idle, []);
});
