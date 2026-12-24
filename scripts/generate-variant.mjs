#!/usr/bin/env node
/**
 * Writes a private variant of the benchmark: the same problems with other IDs, years, option names and record order.
 * Exit codes: 0 written, 2 invalid usage or nothing written.
 */
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { checkBenchmark } from "./lib/integrity.mjs";
import { loadBenchmark } from "./lib/load.mjs";
import { makeVariant } from "./lib/variant.mjs";

const USAGE = `Usage: generate-variant.mjs --seed <text> --out <dir> [--only NN-slug]

  --seed <text>      any text; make it long enough that nobody can guess it
  --out <dir>        a new or empty directory
  --only NN-slug     write one scenario instead of all

The same seed always writes the same files. Every ID gets a code drawn from the seed, every date moves by
28 years (so weekdays and month ends stay put), the options of a question get other names, and the records
are shuffled.

Give the system under test <dir>/fixtures and nothing else. Keep the seed, <dir>/keys and <dir>/references
to yourself until the run is over. Then score it with
  score-submission.mjs <submission> --benchmark <dir>

A variant catches a system that repeats the published answers. It does not stop someone who sets out to
cheat: a short script can translate the public key into any variant without knowing the seed.
`;

function readArguments() {
  const { values } = parseArgs({
    options: {
      help: { type: "boolean", short: "h" },
      seed: { type: "string" },
      out: { type: "string" },
      only: { type: "string" },
    },
  });
  if (values.help) return values;
  if (!values.seed || !values.out) throw new Error("Give a --seed and an --out directory. See --help.");
  // Files of an earlier variant would mix with the new ones.
  if (existsSync(values.out) && readdirSync(values.out).length > 0) throw new Error(`${values.out} is not empty`);
  return values;
}

function selectScenarios(benchmark, only) {
  if (only === undefined) return benchmark;
  const { scenarios } = benchmark;
  if (!Object.hasOwn(scenarios, only)) throw new Error(`Unknown scenario ${only}. Known: ${Object.keys(scenarios).join(", ")}`);
  return { ...benchmark, scenarios: { [only]: scenarios[only] } };
}

/** One scenario cannot meet the rules about the set as a whole, such as that every test is exercised. */
function requireSound(benchmark, only, what) {
  const [problem] = checkBenchmark(benchmark).filter(({ scenario }) => only === undefined || scenario !== null);
  if (problem) throw new Error(`${what} is not sound. ${problem.scenario ?? "benchmark"}: ${problem.message}`);
}

function* filesOf({ rubric, schemas, scenarios }) {
  yield ["rubric.json", rubric];
  for (const [name, schema] of Object.entries(schemas)) yield [`schemas/${name}.schema.json`, schema];
  for (const [id, { fixture, key, reference }] of Object.entries(scenarios)) {
    yield [`fixtures/${id}.json`, fixture];
    yield [`keys/${id}.json`, key];
    yield [`references/${id}.json`, reference];
  }
}

function main() {
  const { help, seed, out, only } = readArguments();
  if (help) {
    console.log(USAGE);
    return;
  }
  const source = selectScenarios(loadBenchmark(), only);
  requireSound(source, only, "The published benchmark");
  const variant = makeVariant(source, seed);
  requireSound(variant, only, "The variant");

  for (const [name, content] of filesOf(variant)) {
    mkdirSync(dirname(join(out, name)), { recursive: true });
    writeFileSync(join(out, name), `${JSON.stringify(content, null, 2)}\n`);
  }
  const count = Object.keys(variant.scenarios).length;
  console.log(`Wrote a variant of ${count} scenario${count === 1 ? "" : "s"} to ${out}. Its references score 100%.`);
}

try {
  main();
} catch (error) {
  console.error(`Nothing written. ${error.message}`);
  process.exitCode = 2;
}
