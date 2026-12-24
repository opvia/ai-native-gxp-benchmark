#!/usr/bin/env node
/**
 * Checks that the benchmark is sound: fixtures, keys, references, hashes, rubric and text rules.
 * Exit codes: 0 sound, 1 problems found, 2 the files could not be read.
 */
import { readdirSync, readFileSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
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
  const problems = checkBenchmark(benchmark).map(({ scenario, message }) => `${scenario ?? "benchmark"}: ${message}`);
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
  }
} catch (error) {
  console.error(`Could not validate. ${error.message}`);
  process.exitCode = 2;
}
