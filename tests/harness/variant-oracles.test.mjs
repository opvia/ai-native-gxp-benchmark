/**
 * Runs the oracle of every scenario on a private variant. An oracle works out the truth from the raw
 * records, so it notices a variant that changes the truth. The key and the reference would not: they
 * are rewritten together with the fixture.
 */
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadBenchmark } from "../../scripts/lib/load.mjs";
import { makeVariant } from "../../scripts/lib/variant.mjs";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const ORACLES = join("tests", "oracles");
const SUFFIX = ".test.mjs";

const workspace = mkdtempSync(join(tmpdir(), "gxp-variant-"));
after(() => rmSync(workspace, { recursive: true, force: true }));
cpSync(join(ROOT, "scripts", "lib"), join(workspace, "scripts", "lib"), { recursive: true });
for (const folder of ["fixtures", "keys", "references", ORACLES]) mkdirSync(join(workspace, folder), { recursive: true });
cpSync(join(ROOT, "tests", "prove.mjs"), join(workspace, "tests", "prove.mjs"));

// Node calls the hook above as soon as no test is running, even while the next oracle is still being loaded.
let allLoaded;
const loading = new Promise((resolve) => { allLoaded = resolve; });
test("every oracle can be loaded", { timeout: 60_000 }, () => loading);

const benchmark = loadBenchmark();
const names = readdirSync(join(ROOT, ORACLES)).filter((name) => name.endsWith(SUFFIX)).map((name) => name.slice(0, -SUFFIX.length));
// The oracle goes through the generator as one more text of the fixture, so the IDs and dates it names change as well.
for (const id of names) benchmark.scenarios[id].fixture.oracle = readFileSync(join(ROOT, ORACLES, id + SUFFIX), "utf8");

const { scenarios } = makeVariant(benchmark, "oracles", []); // the oracles prove the flips on the published files
for (const id of names) {
  const { fixture: { oracle, ...fixture }, key, reference } = scenarios[id];
  // Records are shuffled. Sorting them by ID uses nothing but the records, and brings logs back into the order of time.
  for (const [collection, field] of Object.entries(fixture.identity_keys)) {
    fixture.records[collection].sort((a, b) => (a[field] < b[field] ? -1 : 1));
  }
  // An oracle knows the options by their published names.
  const [option] = fixture.response_spec.questions.flatMap(({ options = [] }) => options);
  const mark = option?.value.slice(option.value.lastIndexOf("_"));
  for (const [folder, content] of Object.entries({ fixtures: fixture, keys: key, references: reference })) {
    writeFileSync(join(workspace, folder, `${id}.json`), JSON.stringify(content).replaceAll(`${mark}"`, '"'));
  }
  const file = join(workspace, ORACLES, id + SUFFIX);
  writeFileSync(file, oracle);
  await import(pathToFileURL(file).href); // registers the tests of the oracle as part of this file
}
allLoaded();
