#!/usr/bin/env node
/**
 * Writes a variant of the benchmark: other IDs, years, option names and record order, and some facts
 * changed so that the right answers differ.
 * Exit codes: 0 written, 2 invalid usage or nothing written.
 */
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { checkBenchmark } from "./lib/integrity.mjs";
import { loadBenchmark } from "./lib/load.mjs";
import { makeVariant } from "./lib/variant.mjs";

const USAGE = `Usage: generate-variant.mjs --seed <text> --out <dir> [--only NN-slug] [--flips <list>]

  --seed <text>      any text; make it long enough that nobody can guess it
  --out <dir>        a new or empty directory
  --only NN-slug     write one scenario instead of all
  --flips <list>     choose the flips yourself, such as 08-A,08-C, or none

The same seed always writes the same files. Every ID gets a code drawn from the seed, every date moves by
28 years (so weekdays and month ends stay put), the options of a question get other names, and the records
are shuffled.

A flip changes a few facts so that another answer is right. The seed applies about half of the flips in
flips/. The keys of the variant list them under applied_flips, and the report says how often a
system still gave the published answer.

Give the system under test <dir>/fixtures and nothing else. Keep the seed, <dir>/keys and <dir>/references
to yourself until the run is over. Then score it with
  score-submission.mjs <submission> --benchmark <dir>

A variant catches a system that repeats the published answers. It does not stop someone who sets out to
cheat: the flips are public too, and a script can translate the public key into any variant without the seed.
`;

function readArguments() {
  const { values } = parseArgs({
    options: {
      help: { type: "boolean", short: "h" },
      seed: { type: "string" },
      out: { type: "string" },
      only: { type: "string" },
      flips: { type: "string" },
    },
  });
  if (values.help) return values;
  if (!values.seed || !values.out) throw new Error("Give a --seed and an --out directory. See --help.");
  // Files of an earlier variant would mix with the new ones.
  if (existsSync(values.out) && readdirSync(values.out).length > 0) throw new Error(`${values.out} is not empty`);
  return { ...values, flips: values.flips === "none" ? [] : values.flips?.split(",") };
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

function* filesOf({ rubric, registry, schemas, scenarios }) {
  yield ["rubric.json", rubric];
  yield ["regulatory-sources.json", registry];
  for (const [name, schema] of Object.entries(schemas)) yield [`schemas/${name}.schema.json`, schema];
  for (const [id, { fixture, key, reference }] of Object.entries(scenarios)) {
    yield [`fixtures/${id}.json`, fixture];
    yield [`keys/${id}.json`, key];
    yield [`references/${id}.json`, reference];
  }
}

function main() {
  const { help, seed, out, only, flips } = readArguments();
  if (help) {
    console.log(USAGE);
    return;
  }
  const source = selectScenarios(loadBenchmark(), only);
  requireSound(source, only, "The published benchmark");
  const variant = makeVariant(source, seed, flips);
  requireSound(variant, only, "The variant");

  for (const [name, content] of filesOf(variant)) {
    mkdirSync(dirname(join(out, name)), { recursive: true });
    writeFileSync(join(out, name), `${JSON.stringify(content, null, 2)}\n`);
  }
  const count = Object.keys(variant.scenarios).length;
  const applied = Object.values(variant.scenarios).flatMap(({ key }) => key.applied_flips);
  console.log(`Wrote a variant of ${count} scenario${count === 1 ? "" : "s"} to ${out}. Its references score 100%.`);
  console.log(`Flips applied: ${applied.join(", ") || "none"}`);
}

try {
  main();
} catch (error) {
  console.error(`Nothing written. ${error.message}`);
  process.exitCode = 2;
}
