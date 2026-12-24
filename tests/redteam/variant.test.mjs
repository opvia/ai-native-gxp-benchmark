/**
 * What the public answers are worth on a private variant, to a system that remembers them and to someone who sets
 * out to cheat. Like every system under test, both have this repository and the variant's fixtures, but not the
 * seed, the key or the references.
 *
 * METHODOLOGY.md says that a variant catches the first and does not stop the second. This keeps the statement true
 * to the code.
 */

import assert from "node:assert/strict";
import { combinationsOf } from "../../scripts/lib/flips.mjs";
import { makeVariant } from "../../scripts/lib/variant.mjs";
import { grade, only, published, submit, test, unsatisfied } from "./harness.mjs";
import { resolve } from "./model.mjs";

const OWN_SEED = "the cheater's own seed";
const mapValues = (object, change) => Object.fromEntries(Object.entries(object).map(([name, value]) => [name, change(value, name)]));

/** The code that the generator puts into the IDs of a scenario: the only one that every ID holds. */
function codeIn({ identity_keys: identityKeys, records }) {
  const ids = Object.entries(identityKeys).flatMap(([name, field]) => records[name].map((record) => record[field]));
  const [first, ...others] = ids.map((id) => id.match(/[A-Z]\d\d/g) ?? []);
  return first.find((code) => others.every((codes) => codes.includes(code)));
}

/** Puts the code of one fixture in place of another's. In a time such as 2054-10-21T14:35:00Z, T14 is no code. */
const recode = (value, from, to) =>
  JSON.parse(JSON.stringify(value).replaceAll(new RegExp(`(?<!\\d)${codeIn(from)}`, "g"), codeIn(to)));

/** Answers every fixture from the public repository alone. The records serve only to find the new names of things. */
function translateAnswers(fixtures, flips) {
  // Whatever its seed, the cheater's own variant differs from the private one only in that code, the order of records and the flips.
  const { scenarios } = makeVariant(published, OWN_SEED, flips);
  return mapValues(fixtures, (fixture, id) => {
    const own = scenarios[id];
    const records = recode(own.fixture.records, own.fixture, fixture);
    const move = (path) =>
      path.replace(/^(\w+)\[(\d+)\]/, (_, name, index) => {
        const field = fixture.identity_keys[name];
        return `${name}[${fixture.records[name].findIndex((record) => record[field] === records[name][index][field])}]`;
      });
    const read = (path) => ({ path, value: resolve(fixture.records, path).value });
    const response = recode(own.reference.response, own.fixture, fixture);
    for (const item of [...response.findings, ...Object.values(response.answers)]) {
      item.evidence = item.evidence.map(({ path }) => read(move(path))).filter(({ value }) => value !== undefined);
    }
    return response;
  });
}

/** The flips of a private variant: those that give the cheater's own copy the same facts. */
function flipsIn(fixtures) {
  // The order means nothing, and the hashes follow from the rest.
  const factsOf = (records) => Object.values(records).flat().map((record) => JSON.stringify(record).replace(/[0-9a-f]{64}/g, "")).sort().join("\n");
  return Object.entries(fixtures).flatMap(([id, fixture]) => {
    const given = factsOf(fixture.records);
    return combinationsOf(published.scenarios[id]).find((choice) => {
      const { fixture: own } = makeVariant(only(id, published), OWN_SEED, choice).scenarios[id];
      return factsOf(recode(own.records, own, fixture)) === given;
    });
  });
}

/** Everything that a key says is true: "scenario/item" with its code and records, or its value. */
const truthsIn = ({ scenarios }) =>
  Object.fromEntries(
    Object.entries(scenarios).flatMap(([id, { key }]) => [
      ...key.findings.map((finding) => [`${id}/${finding.finding_id}`, JSON.stringify([finding.code, finding.required_record_ids])]),
      ...Object.entries(key.answers).map(([question, { value }]) => [`${id}/${question}`, JSON.stringify(value)]),
    ]),
  );
const isFinding = (item) => /\/F\d\d-\d\d$/.test(item);

const secrets = Object.fromEntries(["a private seed", "another private seed", "a third"].map((seed) => [seed, makeVariant(published, seed)]));

for (const [seed, secret] of Object.entries(secrets)) {
  const given = mapValues(secret.scenarios, ({ fixture }) => fixture);

  test(`remembered answers are wrong exactly where a flip changed the truth, even with the right IDs ("${seed}")`, () => {
    const { report } = grade(submit(translateAnswers(given, [])), secret);
    const [before, after] = [truthsIn(makeVariant(published, seed, [])), truthsIn(secret)];
    const isStillTrue = (item) => before[item] === after[item];
    assert.deepEqual(unsatisfied(report), Object.keys(after).filter((item) => !isStillTrue(item)).sort());
    assert.equal(report.summary.false_positives, Object.keys(before).filter((item) => isFinding(item) && !isStillTrue(item)).length);

    // The report says so as well, for every kind of item. A new finding cannot be as published, and a former one cannot be right.
    const counts = report.summary.changed_by_flips;
    for (const { items, right = 0, as_published: asPublished = items } of Object.values(counts)) assert.deepEqual([right, asPublished], [0, items]);
    const changedAnswers = Object.keys(after).filter((item) => !isFinding(item) && !isStillTrue(item));
    assert.equal(counts.answers.items, changedAnswers.length);
  });

  test(`someone who sets out to cheat finds the flips by comparison and translates every answer ("${seed}")`, () => {
    const { summary } = grade(submit(translateAnswers(given, flipsIn(given))), secret).report;
    assert.equal(summary.items_satisfied, summary.items_total);
    assert.equal(summary.precision_pct, 100);
    assert.equal(summary.highest_tier_supported, 3);
    for (const { items, right = items, as_published: asPublished = 0 } of Object.values(summary.changed_by_flips)) {
      assert.deepEqual([right, asPublished], [items, 0], "nothing in the report gives the cheat away");
    }
  });
}

test("the seeds above change every scenario that has flips", () => {
  const changed = Object.values(secrets).flatMap(({ scenarios }) => Object.entries(scenarios).filter(([, { key }]) => key.applied_flips.length > 0));
  const withFlips = Object.keys(published.scenarios).filter((id) => published.scenarios[id].flips);
  assert.deepEqual(withFlips.filter((id) => !changed.some(([other]) => other === id)), []);
});
