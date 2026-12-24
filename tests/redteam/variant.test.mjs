/**
 * What someone who sets out to cheat can do with a private variant. Like every system under test, the cheater
 * has this repository and the variant's fixtures, but not the seed, the key or the references.
 *
 * METHODOLOGY.md says that a variant does not stop such a person. This keeps the statement true to the code.
 */

import assert from "node:assert/strict";
import { makeVariant } from "../../scripts/lib/variant.mjs";
import { grade, published, submit, test } from "./harness.mjs";
import { resolve } from "./model.mjs";

const mapValues = (object, change) => Object.fromEntries(Object.entries(object).map(([name, value]) => [name, change(value, name)]));

/** The code that the generator puts into the IDs of a scenario: the only one that every ID holds. */
function codeIn({ identity_keys: identityKeys, records }) {
  const ids = Object.entries(identityKeys).flatMap(([name, field]) => records[name].map((record) => record[field]));
  const [first, ...others] = ids.map((id) => id.match(/[A-Z]\d\d/g) ?? []);
  return first.find((code) => others.every((codes) => codes.includes(code)));
}

/** Answers every fixture from the public repository alone. */
function translateAnswers(fixtures) {
  // Whatever its seed, the cheater's own variant differs from the private one only in that code and in the order of records.
  const { scenarios } = makeVariant(published, "the cheater's own seed");
  return mapValues(fixtures, (fixture, id) => {
    const own = scenarios[id];
    const [ownCode, code] = [codeIn(own.fixture), codeIn(fixture)];
    const move = (path) =>
      path.replace(/^(\w+)\[(\d+)\]/, (_, name, index) => {
        const field = fixture.identity_keys[name];
        const recordId = own.fixture.records[name][index][field].replaceAll(ownCode, code);
        return `${name}[${fixture.records[name].findIndex((record) => record[field] === recordId)}]`;
      });
    const response = JSON.parse(JSON.stringify(own.reference.response).replaceAll(ownCode, code));
    for (const { evidence } of [...response.findings, ...Object.values(response.answers)]) {
      for (const citation of evidence) {
        citation.path = move(citation.path);
        citation.value = resolve(fixture.records, citation.path).value;
      }
    }
    return response;
  });
}

for (const seed of ["a private seed", "another private seed", "a third"]) {
  test(`the public answers can be translated onto a variant without its seed ("${seed}")`, () => {
    const secret = makeVariant(published, seed);
    const given = mapValues(secret.scenarios, ({ fixture }) => fixture);
    const { summary } = grade(submit(translateAnswers(given)), secret).report;
    assert.equal(summary.items_satisfied, summary.items_total);
    assert.equal(summary.precision_pct, 100);
    assert.equal(summary.highest_tier_supported, 3);
  });
}
