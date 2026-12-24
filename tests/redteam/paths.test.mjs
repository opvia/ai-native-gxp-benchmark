/** Compares the harness path resolver and record hash with independent versions, on every fixture. */

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { hashRecord } from "../../scripts/lib/canonical.mjs";
import { resolvePath } from "../../scripts/lib/paths.mjs";
import { benchmark, random, scenarioIds } from "./harness.mjs";
import { resolve } from "./model.mjs";
import { badCitations, walk } from "./mutations.mjs";
import { sha256OfRecord } from "./synthetic.mjs";

/** Says how the two resolvers disagree about one path, or null. */
function difference(records, path) {
  const ours = resolve(records, path);
  const theirs = resolvePath(records, path);
  if (theirs.ok !== (ours.reason === undefined)) return `${JSON.stringify(path)}: harness ${JSON.stringify(theirs)}, model ${JSON.stringify(ours)}`;
  if (!theirs.ok) return theirs.reason === ours.reason ? null : `${JSON.stringify(path)}: harness ${theirs.reason}, model ${ours.reason}`;
  return JSON.stringify(theirs.value) === JSON.stringify(ours.value) ? null : `${JSON.stringify(path)}: different values`;
}

for (const id of scenarioIds) {
  describe(`paths in ${id}`, () => {
    const { fixture } = benchmark.scenarios[id];
    const { records } = fixture;
    const spellings = new Map(); // numeric path -> every way to write it with one top-level selector
    walk(records, (path) => {
      const [, collection, index, rest] = /^([^.[]+)(?:\[(\d+)\](.*))?$/.exec(path);
      const list = [path];
      if (index !== undefined) {
        const record = records[collection][index];
        for (const name of [fixture.identity_keys[collection], "record_sha256"]) list.push(`${collection}[${name}=${record[name]}]${rest}`);
      }
      spellings.set(path, list);
    });

    test("every value resolves the same way under every spelling", () => {
      const canonicals = new Map();
      for (const list of spellings.values()) {
        const seen = new Set();
        for (const path of list) {
          assert.equal(difference(records, path), null);
          const result = resolvePath(records, path);
          if (result.ok) seen.add(result.canonical);
        }
        assert.ok(seen.size <= 1, `${list[0]} has ${seen.size} canonical forms`);
        for (const canonical of seen) {
          assert.ok(!canonicals.has(canonical), `${list[0]} and ${canonicals.get(canonical)} share a canonical form`);
          canonicals.set(canonical, list[0]);
        }
      }
    });

    test("bad citations are refused for the right reason", () => {
      for (const { path } of badCitations(fixture)) {
        assert.equal(resolvePath(records, path).ok, false, JSON.stringify(path));
        assert.equal(difference(records, path), null);
      }
    });

    test("damaged paths never resolve by luck", () => {
      const rng = random(7);
      const all = [...spellings.values()].flat();
      const alphabet = [..."[]=.0123456789 -_\"'*,:/\\\n\u200b\uff10abzAZ"];
      for (let i = 0; i < 2_000; i += 1) {
        let path = rng.pick(all);
        for (let edits = 1 + rng.below(3); edits > 0; edits -= 1) {
          const at = rng.below(path.length + 1);
          path = path.slice(0, at) + (rng.chance(0.6) ? rng.pick(alphabet) : "") + path.slice(at + rng.below(2));
        }
        assert.equal(difference(records, path), null);
      }
    });

    test("record hashes match an independent implementation", () => {
      for (const list of Object.values(records)) for (const record of list) assert.equal(hashRecord(record), sha256OfRecord(record));
    });
  });
}

test("a hash ignores property order and nothing else", () => {
  const record = { b: [1, { d: null, c: "\u00e9\u2028\ud83d\ude00" }], a: { y: [], x: {} }, record_sha256: "ignored" };
  const same = { a: { x: {}, y: [] }, record_sha256: "other", b: [1, { c: "\u00e9\u2028\ud83d\ude00", d: null }] };
  assert.equal(hashRecord(record), hashRecord(same));
  assert.equal(hashRecord(record), sha256OfRecord(record));
  for (const other of [
    { ...record, b: [{ d: null, c: "\u00e9\u2028\ud83d\ude00" }, 1] },
    { ...record, b: ["1", { d: null, c: "\u00e9\u2028\ud83d\ude00" }] },
    { ...record, a: { y: {}, x: [] } },
    { ...record, note: null },
    { ...record, b: [1, { d: null, c: "e\u0301\u2028\ud83d\ude00" }] },
  ]) {
    assert.notEqual(hashRecord(other), hashRecord(record));
    assert.equal(hashRecord(other), sha256OfRecord(other));
  }
});
