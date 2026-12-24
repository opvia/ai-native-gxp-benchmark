/** The small modules on their own, where a mistake would be hard to see in a whole report. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { canonicalJson, hashRecord } from "../../scripts/lib/canonical.mjs";
import { validateSchema } from "../../scripts/lib/schema.mjs";
import { instantOf, roundHalfUp } from "../../scripts/lib/values.mjs";

test("canonical JSON sorts names at every depth and keeps the order of lists", () => {
  assert.equal(canonicalJson({ b: [2, { z: null, a: "\u00e9" }], a: 1.5 }), '{"a":1.5,"b":[2,{"a":"\u00e9","z":null}]}');
});

test("a record hash is the SHA-256 of its canonical JSON without the hash itself", () => {
  // printf '{"id":"A-1","n":1}' | shasum -a 256
  const expected = "f3d091456b9a99653a929f046c8afb2180fae7ecf15cb28d85c11a7f9143c526";
  assert.equal(hashRecord({ n: 1, id: "A-1" }), expected);
  assert.equal(hashRecord({ record_sha256: "anything", id: "A-1", n: 1 }), expected);
});

test("decimals round half up on their digits, not on their binary value", () => {
  for (const [number, places, expected] of [
    [1.005, 2, 101n],
    [1.0049, 2, 100n],
    [12.45, 1, 125n],
    [-0.25, 1, -3n],
    [2.5, 0, 3n],
    [7, 3, 7000n],
    [1e21, 0, 10n ** 21n],
    [5e-324, 2, 0n],
  ]) {
    assert.equal(roundHalfUp(number, places), expected, `${number} to ${places}`);
  }
});

test("an instant needs a real date and an offset", () => {
  const noon = instantOf("2026-03-12T12:00:00Z");
  for (const same of ["2026-03-12T12:00Z", "2026-03-12T12:00:00.000Z", "2026-03-12T14:00:00+02:00", "2026-03-11T22:30:00-13:30"]) {
    assert.equal(instantOf(same), noon, same);
  }
  assert.notEqual(instantOf("2026-03-12T12:00:00.001Z"), noon);
  for (const none of ["2026-03-12", "2026-03-12T12:00:00", "2026-02-30T12:00:00Z", "2026-03-12T24:00:00Z", "12 March 2026", "2026-03-12T12:00:00+25:00"]) {
    assert.equal(instantOf(none), null, none);
  }
});

test("each schema keyword accepts and rejects", () => {
  const cases = [
    [{ type: ["string", "null"] }, ["", null], [0, false, [], {}]],
    [{ type: "integer" }, [0, -3], [1.5, "1"]],
    [{ type: "number" }, [1.5], [Infinity, NaN]],
    [{ const: "a" }, ["a"], ["b", ["a"]]],
    [{ enum: ["a", 1, null] }, ["a", 1, null], ["1", {}]],
    [{ required: ["a"] }, [{ a: undefined }, "not an object"], [{}, { b: 1 }]],
    [{ properties: { a: { type: "string" } }, additionalProperties: false }, [{}, { a: "" }], [{ a: 1 }, { b: "" }]],
    [{ additionalProperties: { type: "number" } }, [{ x: 1 }], [{ x: "1" }]],
    [{ propertyNames: { pattern: "^x" } }, [{ x1: 0 }], [{ y: 0 }]],
    [{ minProperties: 1 }, [{ a: 0 }], [{}]],
    [{ items: { type: "string" }, minItems: 1, maxItems: 2, uniqueItems: true }, [["a"], ["a", "b"]], [[], [1], ["a", "b", "c"], ["a", "a"]]],
    [{ minLength: 1 }, ["a", 0], [""]],
    [{ pattern: "^a$" }, ["a", 0], ["ab"]],
    [{ minimum: 0 }, [0, "x"], [-1]],
    [{ allOf: [{ type: "string" }, { minLength: 2 }] }, ["ab"], ["a", 5]],
    [{ if: { type: "string" }, then: { minLength: 2 }, else: { minimum: 1 } }, ["ab", 1], ["a", 0]],
    [{ $defs: { t: { type: "string" } }, $ref: "#/$defs/t" }, ["a"], [1]],
    [{ properties: { a: false } }, [{}, { b: 1 }], [{ a: 1 }]],
  ];
  for (const [schema, valid, invalid] of cases) {
    for (const value of valid) assert.deepEqual(validateSchema(schema, value), [], `${JSON.stringify(schema)} should accept ${JSON.stringify(value)}`);
    for (const value of invalid) assert.notDeepEqual(validateSchema(schema, value), [], `${JSON.stringify(schema)} should reject ${JSON.stringify(value)}`);
  }
});

test("a schema rule that is not implemented stops the check, even where the value never reaches it", () => {
  for (const schema of [
    { maxLength: 3 },
    { properties: { absent: { oneOf: [] } } },
    { $defs: { unused: { items: { format: "date" } } } },
    { then: { not: {} } },
    { type: "text" },
    { $ref: "other.json#/$defs/x" },
    { $ref: "#/$defs/absent" },
    { items: "string" },
  ]) {
    assert.throws(() => validateSchema(schema, {}), Error, JSON.stringify(schema));
  }
});

test("a violation points to its place, with special characters escaped", () => {
  const schema = { additionalProperties: { items: { type: "string" } } };
  assert.deepEqual(validateSchema(schema, { "a/b~c": ["x", 1] }), [{ pointer: "/a~1b~0c/1", message: "must be string, got number" }]);
});
