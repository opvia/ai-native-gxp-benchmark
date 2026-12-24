/** Fixed habits that understand nothing must earn nothing that matters. */

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { BASELINES, gradeBaseline, runBaselines } from "../../scripts/baselines.mjs";
import { benchmark, disagreements, published, submit } from "./harness.mjs";

describe("mechanical baselines", () => {
  const { rows, problems } = runBaselines(published);

  test("support Tier 1 only, pass no hard gate, and miss something in every scenario", () => {
    assert.deepEqual(problems, []);
    for (const { name, highest_tier_supported } of rows) assert.equal(highest_tier_supported, 1, name);
  });

  test("are graded as the independent model grades them", () => {
    for (const name of Object.keys(BASELINES)) {
      const responses = Object.fromEntries(Object.entries(benchmark.scenarios).map(([id, { fixture }]) => [id, BASELINES[name].respond(fixture)]));
      assert.deepEqual(disagreements(gradeBaseline(name, benchmark), submit(responses)), [], name);
    }
  });

  test("see the fixture and never the key", () => {
    for (const [name, { respond }] of Object.entries(BASELINES)) {
      for (const { fixture } of Object.values(published.scenarios)) {
        const before = JSON.stringify(fixture);
        const [once, again] = [respond(fixture), respond(fixture)].map((response) => JSON.stringify(response));
        assert.equal(once, again, `${name} is not repeatable`);
        assert.equal(JSON.stringify(fixture), before, `${name} changed the fixture`);
      }
    }
  });
});

test("the right option is not usually in the same place", () => {
  const places = Object.values(published.scenarios).flatMap(({ fixture, key }) =>
    fixture.response_spec.questions
      .filter(({ type }) => type === "enum")
      .map(({ id, options }) => {
        const at = options.findIndex(({ value }) => value === key.answers[id].value);
        return at === options.length - 1 ? "last" : String(at + 1);
      }),
  );
  if (places.length < 8) return;
  for (const place of new Set(places)) {
    const share = places.filter((other) => other === place).length / places.length;
    assert.ok(share <= 0.5, `option ${place} is right in ${Math.round(100 * share)}% of ${places.length} questions`);
  }
});
