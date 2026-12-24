import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SubmissionError } from "./grade.mjs";
import { parseJson } from "./json.mjs";
import { mapValues } from "./map.mjs";
import { validateSchema } from "./schema.mjs";

const REPOSITORY = fileURLToPath(new URL("../..", import.meta.url));
const SCENARIO_FOLDERS = { fixture: "fixtures", key: "keys", reference: "references" };

function readJson(file) {
  const text = readFileSync(file, "utf8");
  try {
    return parseJson(text);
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

/** Reads one scenario from disk. Its flips are optional. */
export function loadScenario(id, rootDir = REPOSITORY) {
  const read = (folder) => readJson(join(rootDir, folder, `${id}.json`));
  return {
    ...mapValues(SCENARIO_FOLDERS, read),
    ...(existsSync(join(rootDir, "flips", `${id}.json`)) && { flips: read("flips") }),
  };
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

  const flips = existsSync(join(rootDir, "flips")) ? namesIn(join(rootDir, "flips"), ".json") : [];
  const stray = flips.filter((id) => !ids.includes(id));
  if (stray.length > 0) throw new Error(`Flips without a scenario: ${stray.map((id) => `flips/${id}.json`).join(", ")}`);

  const schemaDir = join(rootDir, "schemas");
  return {
    rubric: readJson(join(rootDir, "rubric.json")),
    registry: readJson(join(rootDir, "regulatory-sources.json")),
    schemas: Object.fromEntries(
      namesIn(schemaDir, ".schema.json").map((name) => [name, readJson(join(schemaDir, `${name}.schema.json`))])
    ),
    scenarios: Object.fromEntries(ids.map((id) => [id, loadScenario(id, rootDir)])),
  };
}

/** The wrapper around one response. The response itself is checked with the whole submission. */
const responseFileSchema = (id) => ({
  type: "object",
  required: ["fixture_id", "response"],
  additionalProperties: false,
  properties: { fixture_id: { description: "The file name.", const: id }, response: true },
});

/**
 * Reads a submission file, or assembles one from a directory of per-scenario files shaped
 * `{ fixture_id, response }` and named after their scenario.
 */
export function loadSubmission(fileOrDirectory) {
  if (!statSync(fileOrDirectory).isDirectory()) return readJson(fileOrDirectory);

  const files = namesIn(fileOrDirectory, ".json").map((id) => [id, readJson(join(fileOrDirectory, `${id}.json`))]);
  if (files.length === 0) throw new Error(`${fileOrDirectory} holds no .json files, so there is nothing to score`);
  const errors = files.flatMap(([id, file]) =>
    validateSchema(responseFileSchema(id), file).map(({ pointer, message }) => ({ pointer: `/${id}${pointer}`, message }))
  );
  if (errors.length > 0) throw new SubmissionError(errors);

  const name = basename(resolve(fileOrDirectory));
  // Object.fromEntries, because assigning to a file name like __proto__ would replace the prototype.
  const responses = Object.fromEntries(files.map(([id, { response }]) => [id, response]));
  return { schema_version: "2.0.0", submission_id: name, system_name: name, responses };
}
