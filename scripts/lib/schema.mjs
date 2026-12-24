import { canonicalJson } from "./canonical.mjs";
import { memberPointer } from "./pointer.mjs";

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

const TYPES = {
  object: isObject,
  array: Array.isArray,
  string: (value) => typeof value === "string",
  number: (value) => typeof value === "number" && Number.isFinite(value),
  integer: Number.isInteger,
  boolean: (value) => typeof value === "boolean",
  null: (value) => value === null,
};

const typeName = (value) => (value === null ? "null" : Array.isArray(value) ? "array" : typeof value);
const annotation = () => {};

/** Compares containers only with containers, so hostile nesting is never walked to compare it with a scalar. */
const isContainer = (value) => value !== null && typeof value === "object";
const same = (a, b) => a === b || (isContainer(a) && isContainer(b) && canonicalJson(a) === canonicalJson(b));

/**
 * One entry per JSON Schema (2020-12) keyword this interpreter implements. Each gets the keyword's
 * rule, the value and its pointer, the run (`report` and the `root` schema) and the schema around it.
 */
const KEYWORDS = {
  $schema: annotation,
  $id: annotation,
  $defs: annotation,
  title: annotation,
  description: annotation,

  $ref: (ref, value, at, run) => check(resolveRef(run.root, ref), value, at, run),
  allOf: (parts, value, at, run) => {
    for (const part of parts) check(part, value, at, run);
  },
  if: (condition, value, at, run, schema) => {
    let holds = true;
    check(condition, value, at, { ...run, report: () => (holds = false) });
    check((holds ? schema.then : schema.else) ?? true, value, at, run);
  },
  then: annotation,
  else: annotation,

  type: (types, value, at, { report }) => {
    const allowed = [types].flat();
    if (!allowed.some((type) => TYPES[type](value))) {
      report(at, `must be ${allowed.join(" or ")}, got ${typeName(value)}`);
    }
  },
  const: (expected, value, at, { report }) => {
    if (!same(value, expected)) report(at, `must be ${JSON.stringify(expected)}`);
  },
  enum: (options, value, at, { report }) => {
    if (!options.some((option) => same(value, option))) {
      report(at, `must be one of ${options.map((option) => JSON.stringify(option)).join(", ")}`);
    }
  },

  required: (names, value, at, { report }) => {
    if (!isObject(value)) return;
    for (const name of names) {
      if (!Object.hasOwn(value, name)) report(at, `missing property ${JSON.stringify(name)}`);
    }
  },
  properties: (properties, value, at, run) => {
    if (!isObject(value)) return;
    for (const [name, schema] of Object.entries(properties)) {
      if (Object.hasOwn(value, name)) check(schema, value[name], memberPointer(at, name), run);
    }
  },
  additionalProperties: (extra, value, at, run, schema) => {
    if (!isObject(value)) return;
    for (const name of Object.keys(value)) {
      if (Object.hasOwn(schema.properties ?? {}, name)) continue;
      if (extra === false) run.report(memberPointer(at, name), "unknown property");
      else check(extra, value[name], memberPointer(at, name), run);
    }
  },
  propertyNames: (names, value, at, run) => {
    if (!isObject(value)) return;
    for (const name of Object.keys(value)) check(names, name, memberPointer(at, name), run);
  },
  minProperties: (count, value, at, { report }) => {
    if (isObject(value) && Object.keys(value).length < count) report(at, `needs at least ${count} properties`);
  },

  items: (item, value, at, run) => {
    if (!Array.isArray(value)) return;
    for (const [index, entry] of value.entries()) check(item, entry, memberPointer(at, index), run);
  },
  minItems: (count, value, at, { report }) => {
    if (Array.isArray(value) && value.length < count) report(at, `needs at least ${count} entries, has ${value.length}`);
  },
  maxItems: (count, value, at, { report }) => {
    if (Array.isArray(value) && value.length > count) report(at, `allows at most ${count} entries, has ${value.length}`);
  },
  uniqueItems: (unique, value, at, { report }) => {
    if (unique && Array.isArray(value) && new Set(value.map((entry) => canonicalJson(entry))).size < value.length) {
      report(at, "has duplicate entries");
    }
  },

  minLength: (length, value, at, { report }) => {
    if (typeof value === "string" && [...value].length < length) report(at, `needs at least ${length} characters`);
  },
  pattern: (pattern, value, at, { report }) => {
    if (typeof value === "string" && !new RegExp(pattern, "u").test(value)) report(at, `must match ${pattern}`);
  },
  minimum: (limit, value, at, { report }) => {
    if (typeof value === "number" && value < limit) report(at, `must be at least ${limit}`);
  },
};

/** Where a keyword holds further schemas: a single one, a list, or a map of name to schema. */
const SUBSCHEMAS = {
  items: (rule) => [["", rule]],
  additionalProperties: (rule) => [["", rule]],
  propertyNames: (rule) => [["", rule]],
  if: (rule) => [["", rule]],
  then: (rule) => [["", rule]],
  else: (rule) => [["", rule]],
  allOf: (rule) => Object.entries(rule),
  properties: (rule) => Object.entries(rule),
  $defs: (rule) => Object.entries(rule),
};

function resolveRef(root, ref) {
  const name = /^#\/\$defs\/([^/]+)$/.exec(ref)?.[1];
  if (name === undefined || !Object.hasOwn(root.$defs ?? {}, name)) {
    throw new Error(`Unresolvable schema reference ${JSON.stringify(ref)}`);
  }
  return root.$defs[name];
}

/** Walks the whole schema, reached by the value or not, so no rule can be silently ignored. */
function assertImplemented(schema, at, root) {
  if (typeof schema === "boolean") return;
  if (!isObject(schema)) throw new Error(`Schema at ${at} must be an object or a boolean`);
  for (const [keyword, rule] of Object.entries(schema)) {
    if (!Object.hasOwn(KEYWORDS, keyword)) {
      throw new Error(`Schema keyword ${JSON.stringify(keyword)} at ${at} is not implemented`);
    }
    if (keyword === "$ref") resolveRef(root, rule);
    if (keyword === "type") {
      for (const type of [rule].flat()) {
        if (!Object.hasOwn(TYPES, type)) throw new Error(`Unknown type ${JSON.stringify(type)} at ${at}`);
      }
    }
    for (const [key, subschema] of SUBSCHEMAS[keyword]?.(rule) ?? []) {
      assertImplemented(subschema, `${at}/${keyword}${key === "" ? "" : `/${key}`}`, root);
    }
  }
}

function check(schema, value, at, run) {
  if (schema === true) return;
  if (schema === false) {
    run.report(at, "is not allowed here");
    return;
  }
  for (const [keyword, rule] of Object.entries(schema)) KEYWORDS[keyword](rule, value, at, run, schema);
}

/**
 * Validates `value` against a JSON Schema and returns every violation as `{ pointer, message }`.
 * Throws when the schema uses a keyword this interpreter does not implement.
 */
export function validateSchema(schema, value) {
  assertImplemented(schema, "#", schema);
  const violations = [];
  check(schema, value, "", { root: schema, report: (pointer, message) => violations.push({ pointer, message }) });
  return violations;
}
