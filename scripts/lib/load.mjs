import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SubmissionError } from "./grade.mjs";

const REPOSITORY = fileURLToPath(new URL("../..", import.meta.url));
const SCENARIO_FOLDERS = { fixture: "fixtures", key: "keys", reference: "references" };

function readJson(file) {
  const text = readFileSync(file, "utf8");
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`${file} is not valid JSON: ${error.message}`);
  }
}

function namesIn(directory, suffix) {
  return readdirSync(directory)
    .filter((name) => name.endsWith(suffix))
    .map((name) => name.slice(0, -suffix.length))
    .sort();
}

/** Reads a benchmark from disk. Every scenario needs its fixture, key and reference file. */
export function loadBenchmark(rootDir = REPOSITORY) {
  const folders = Object.values(SCENARIO_FOLDERS);
  const present = new Set(folders.flatMap((folder) => namesIn(join(rootDir, folder), ".json").map((id) => `${folder}/${id}`)));
  const ids = [...new Set([...present].map((name) => basename(name)))].sort();
  const missing = ids.flatMap((id) => folders.map((folder) => `${folder}/${id}`)).filter((name) => !present.has(name));
  if (missing.length > 0) {
    throw new Error(`Incomplete scenarios, missing: ${missing.map((name) => `${name}.json`).join(", ")}`);
  }

  const readScenario = (id) =>
    Object.fromEntries(
      Object.entries(SCENARIO_FOLDERS).map(([part, folder]) => [part, readJson(join(rootDir, folder, `${id}.json`))])
    );
  const schemaDir = join(rootDir, "schemas");
  return {
    rubric: readJson(join(rootDir, "rubric.json")),
    schemas: Object.fromEntries(
      namesIn(schemaDir, ".schema.json").map((name) => [name, readJson(join(schemaDir, `${name}.schema.json`))])
    ),
    scenarios: Object.fromEntries(ids.map((id) => [id, readScenario(id)])),
  };
}

/**
 * Reads a submission file, or assembles one from a directory of per-scenario files shaped
 * `{ fixture_id, response }` and named after their scenario.
 */
export function loadSubmission(fileOrDirectory) {
  if (!statSync(fileOrDirectory).isDirectory()) return readJson(fileOrDirectory);

  const errors = [];
  const responses = {};
  for (const id of namesIn(fileOrDirectory, ".json")) {
    const { fixture_id: fixtureId, response, ...unknown } = readJson(join(fileOrDirectory, `${id}.json`)) ?? {};
    if (fixtureId !== id) errors.push({ pointer: `/${id}/fixture_id`, message: `must be ${JSON.stringify(id)}, like the file name` });
    for (const name of Object.keys(unknown)) errors.push({ pointer: `/${id}/${name}`, message: "unknown property" });
    responses[id] = response ?? null;
  }
  if (errors.length > 0) throw new SubmissionError(errors);

  const name = basename(resolve(fileOrDirectory));
  return { schema_version: "2.0.0", submission_id: name, system_name: name, responses };
}
