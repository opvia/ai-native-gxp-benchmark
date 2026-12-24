import { hashRecord } from "./canonical.mjs";
import { mapStrings } from "./map.mjs";
import { replaceAt } from "./paths.mjs";
import { stringsIn } from "./text.mjs";
import { isLeaf } from "./values.mjs";

const SHA_256 = /^[0-9a-f]{64}$/;
const hashesIn = (records) => [...stringsIn(records)].map(({ text }) => text).filter((text) => SHA_256.test(text));
export const quotesHashes = (records) => hashesIn(records).length > 0;

/**
 * What each SHA-256 in the records stands for: a record as it is now, or as it was before a change.
 * Maps the hash to the identity of the record and to `undo`, the values to put back for that version.
 *
 * A change log names the record, the old value and the new one, so an earlier version is found by
 * swapping one value for another from a row that names the record and holds both. A hash that belongs
 * to nothing here, such as the checksum of a file, is left out.
 */
export function versionsByHash(fixture) {
  const rows = rowsOf(fixture);
  const versions = new Map(rows.map(({ identity, content }) => [hashRecord(content), { identity, undo: [] }]));
  const unexplained = new Set(hashesIn(fixture.records).filter((hash) => !versions.has(hash)));

  const known = rows.map((row) => ({ ...row, undo: [] }));
  for (const { identity, content, undo } of known) { // also visits the versions found on the way, so changes can be undone in turn
    if (unexplained.size === 0) break;
    for (const row of rows) {
      const told = leavesOf(row.content).map(({ value }) => value);
      if (row.identity === identity || !told.includes(identity)) continue;
      for (const { place, value } of leavesOf(content)) {
        for (const earlier of told.includes(value) ? told : []) {
          const version = { identity, content: replaceAt(content, place, earlier), undo: [...undo, { place, value: earlier }] };
          const hash = hashRecord(version.content);
          if (!unexplained.delete(hash)) continue;
          versions.set(hash, { identity, undo: version.undo });
          known.push(version);
        }
      }
    }
  }
  return versions;
}

/**
 * Returns a function that copies a JSON value from the fixture, rewrites its texts, and computes again
 * every hash that `versions` explains. The contents come from `fixture`, so they may have changed since.
 */
export function copyWithNewHashes(fixture, versions, rewriteText) {
  const current = new Map(rowsOf(fixture).map(({ identity, content }) => [identity, content]));
  const computed = new Map();
  const isHash = (text) => versions.has(text) && current.has(versions.get(text).identity);
  const newHash = (hash) => {
    if (!computed.has(hash)) {
      const { identity, undo } = versions.get(hash);
      const content = undo.reduce((version, { place, value }) => replaceAt(version, place, value), current.get(identity));
      computed.set(hash, hashRecord(copy(content))); // the content may quote other hashes
    }
    return computed.get(hash);
  };
  const copy = (value) => mapStrings(value, (text) => (isHash(text) ? newHash(text) : rewriteText(text)));
  return copy;
}

const rowsOf = ({ identity_keys: identityKeys, records }) =>
  Object.entries(records).flatMap(([name, entries]) =>
    entries.map(({ record_sha256: _own, ...content }) => ({ identity: content[identityKeys[name]], content }))
  );

const leavesOf = (value, place = []) =>
  isLeaf(value) ? [{ place, value }] : Object.entries(value).flatMap(([name, child]) => leavesOf(child, [...place, name]));
