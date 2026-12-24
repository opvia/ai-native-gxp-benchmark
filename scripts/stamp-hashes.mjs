#!/usr/bin/env node
/**
 * Rewrites record_sha256 in the fixtures named on the command line, and formats the file.
 * Records listed in the key's intentional_hash_mismatches keep the hash they have.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { hashRecord } from "./lib/canonical.mjs";

const files = process.argv.slice(2);
if (files.length === 0) {
  console.error("Usage: stamp-hashes.mjs <fixtures/NN-slug.json> [...]");
  process.exit(2);
}

for (const file of files) {
  const fixture = JSON.parse(readFileSync(file, "utf8"));
  const keyFile = join(dirname(file), "..", "keys", basename(file));
  const key = existsSync(keyFile) ? JSON.parse(readFileSync(keyFile, "utf8")) : {};
  const mismatched = new Set(key.intentional_hash_mismatches);

  let changed = 0;
  for (const [collection, records] of Object.entries(fixture.records)) {
    for (const record of records) {
      const identity = record[fixture.identity_keys[collection]];
      if (mismatched.has(identity)) {
        console.log(`${file}: left ${identity} mismatched on purpose`);
        continue;
      }
      const hash = hashRecord(record);
      if (record.record_sha256 !== hash) changed += 1;
      record.record_sha256 = hash;
    }
  }
  writeFileSync(file, `${JSON.stringify(fixture, null, 2)}\n`);
  console.log(`${file}: ${changed} hashes updated`);
}
