#!/usr/bin/env node
/**
 * Checks that the benchmark is sound: fixtures, keys, references, flips, oracles, hashes, rubric and text rules.
 * Exit codes: 0 sound, 1 problems found, 2 the files could not be read.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { checkFlips } from "./lib/check-flips.mjs";
import { combinationsOf } from "./lib/flips.mjs";
import { checkBenchmark } from "./lib/integrity.mjs";
import { loadBenchmark } from "./lib/load.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const TEXT_FILES = new Set([".md", ".json", ".mjs", ".yml", ".yaml", ".cff"]);
const EM_DASH = "\u2014";

function* textFiles(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const file = join(directory, entry.name);
    if (entry.isDirectory()) {
      const skipped = entry.name === "node_modules" || (entry.name.startsWith(".") && entry.name !== ".github");
      if (!skipped) yield* textFiles(file);
    } else if (TEXT_FILES.has(extname(entry.name))) {
      yield file;
    }
  }
}

try {
  const benchmark = loadBenchmark(ROOT);
  const found = checkBenchmark(benchmark);
  if (found.length === 0) found.push(...checkFlips(benchmark));
  const problems = found.map(({ scenario, message }) => `${scenario ?? "benchmark"}: ${message}`);
  for (const [id, { flips }] of Object.entries(benchmark.scenarios)) {
    // Only an oracle, which works the answers out from the records, shows that the key follows from them.
    const oracle = `tests/oracles/${id}.test.mjs`;
    const source = existsSync(join(ROOT, oracle)) ? readFileSync(join(ROOT, oracle), "utf8") : null;
    if (source === null) problems.push(`${id}: has no oracle, which would be ${oracle}`);
    else if (!source.includes(id)) problems.push(`${id}: its oracle ${oracle} never names it`);
    else if (flips && !/\bprove\(/.test(source)) problems.push(`${id}: its oracle ${oracle} must call prove(), or its flips are not proved`);
  }
  for (const file of textFiles(ROOT)) {
    if (readFileSync(file, "utf8").includes(EM_DASH)) problems.push(`${relative(ROOT, file)}: contains an em dash`);
  }

  if (problems.length > 0) {
    console.error(`${problems.length} problem${problems.length === 1 ? "" : "s"} found`);
    for (const problem of problems) console.error(`  ${problem}`);
    process.exitCode = 1;
  } else {
    const keys = Object.values(benchmark.scenarios).map(({ key }) => key);
    const findings = keys.reduce((total, key) => total + key.findings.length, 0);
    const answers = keys.reduce((total, key) => total + Object.keys(key.answers).length, 0);
    console.log(`Sound: ${keys.length} scenarios, ${findings} expected findings, ${answers} questions. Every reference scores 100%.`);
    const flipped = Object.values(benchmark.scenarios).filter(({ flips }) => flips);
    const versions = flipped.reduce((total, scenario) => total + combinationsOf(scenario).length - 1, 0);
    if (versions > 0) console.log(`The flips of ${flipped.length} of them make ${versions} further versions, all sound as well.`);
  }
} catch (error) {
  console.error(`Could not validate. ${error.message}`);
  process.exitCode = 2;
}
