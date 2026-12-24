import assert from "node:assert/strict";
import { test } from "node:test";
import { applyFlips, combinationsOf } from "../scripts/lib/flips.mjs";
import { loadScenario } from "../scripts/lib/load.mjs";
import { mapValues } from "../scripts/lib/map.mjs";
import { QUESTION_TYPES } from "../scripts/lib/values.mjs";

/**
 * Proves the key of a scenario from its records, as published and after every choice of its flips.
 *
 * `solve(fixture)` returns `{ findings: [{ code, record_ids }], answers: { Q1: ... } }`: every finding with
 * the record IDs that it requires, and the answer to every question. If the key isolates another party, it
 * also returns `isolated_record_ids`.
 *
 * `checks` maps a name to a function that asserts something else about the fixture, such as "the quantities
 * add up". It gets the fixture and what `solve` made of it.
 */
export function prove(id, solve, checks = {}) {
  const scenario = loadScenario(id);
  for (const flipIds of combinationsOf(scenario)) {
    const version = flipIds.length === 0 ? "as published" : `with ${flipIds.join(" and ")}`;
    const flipped = applyFlips(scenario, flipIds);
    test(`${version}: the key follows from the records`, () => assertProved(flipped, solve));
    for (const [name, check] of Object.entries(checks)) {
      test(`${version}: ${name}`, () => check(given(flipped), solve(given(flipped))));
    }
  }
}

/** Asserts that `solve` finds what the key says, no more and no less. */
export function assertProved({ fixture, key }, solve) {
  const { findings, answers, isolated_record_ids: isolated = [] } = solve(given({ fixture }));
  const permitted = key.permitted_observations.map(nameOf); // true, but not required
  const found = findings.map(nameOf).filter((finding) => !permitted.includes(finding));
  assert.deepEqual(found.sort(), key.findings.map(nameOf).sort());

  for (const question of fixture.response_spec.questions) {
    const [answer, expected] = [answers[question.id], key.answers[question.id].value];
    const isSame = answer !== undefined && QUESTION_TYPES[question.type].same(answer, expected, question);
    assert.ok(isSame, `${question.id}: the records give ${JSON.stringify(answer)}, the key says ${JSON.stringify(expected)}`);
  }
  assert.deepEqual([...isolated].sort(), [...key.isolated_record_ids].sort());
}

/** A solver gets no key. The records come in reverse order, because their order in the file means nothing. */
const given = ({ fixture }) =>
  structuredClone({ ...fixture, records: mapValues(fixture.records, (entries) => entries.toReversed()) });

const nameOf = ({ code, required_record_ids: required, record_ids: ids = required }) => `${code}: ${[...ids].sort().join(", ")}`;
