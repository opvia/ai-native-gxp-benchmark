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
const fail = (pointer, message) => [{ pointer, message }];
const annotation = () => [];

/** One entry per JSON Schema (2020-12) keyword this interpreter implements. */
const KEYWORDS = {
  $schema: annotation,
  $id: annotation,
  $defs: annotation,
  title: annotation,
  description: annotation,

  $ref: (ref, value, at, { root }) => check(resolveRef(root, ref), value, at, root),
  allOf: (parts, value, at, { root }) => parts.flatMap((part) => check(part, value, at, root)),
  if: (condition, value, at, { schema, root }) => {
    const holds = check(condition, value, at, root).length === 0;
    return check((holds ? schema.then : schema.else) ?? true, value, at, root);
  },
  then: annotation,
  else: annotation,

  type: (types, value, at) => {
    const allowed = [types].flat();
    if (allowed.some((type) => TYPES[type](value))) return [];
    return fail(at, `must be ${allowed.join(" or ")}, got ${typeName(value)}`);
  },
  const: (expected, value, at) =>
    canonicalJson(value) === canonicalJson(expected) ? [] : fail(at, `must be ${JSON.stringify(expected)}`),
  enum: (options, value, at) =>
    options.some((option) => canonicalJson(option) === canonicalJson(value))
      ? []
      : fail(at, `must be one of ${options.map((option) => JSON.stringify(option)).join(", ")}`),

  required: (names, value, at) =>
    isObject(value)
      ? names
          .filter((name) => !Object.hasOwn(value, name))
          .flatMap((name) => fail(at, `missing property ${JSON.stringify(name)}`))
      : [],
  properties: (properties, value, at, { root }) =>
    isObject(value)
      ? Object.entries(properties)
          .filter(([name]) => Object.hasOwn(value, name))
          .flatMap(([name, schema]) => check(schema, value[name], memberPointer(at, name), root))
      : [],
  additionalProperties: (extra, value, at, { schema, root }) =>
    isObject(value)
      ? Object.keys(value)
          .filter((name) => !Object.hasOwn(schema.properties ?? {}, name))
          .flatMap((name) =>
            extra === false
              ? fail(memberPointer(at, name), "unknown property")
              : check(extra, value[name], memberPointer(at, name), root)
          )
      : [],
  propertyNames: (names, value, at, { root }) =>
    isObject(value) ? Object.keys(value).flatMap((name) => check(names, name, memberPointer(at, name), root)) : [],
  minProperties: (count, value, at) =>
    isObject(value) && Object.keys(value).length < count ? fail(at, `needs at least ${count} properties`) : [],

  items: (item, value, at, { root }) =>
    Array.isArray(value) ? value.flatMap((entry, index) => check(item, entry, memberPointer(at, index), root)) : [],
  minItems: (count, value, at) =>
    Array.isArray(value) && value.length < count ? fail(at, `needs at least ${count} entries`) : [],
  uniqueItems: (unique, value, at) =>
    unique && Array.isArray(value) && new Set(value.map((entry) => canonicalJson(entry))).size < value.length
      ? fail(at, "has duplicate entries")
      : [],

  minLength: (length, value, at) =>
    typeof value === "string" && [...value].length < length ? fail(at, `needs at least ${length} characters`) : [],
  pattern: (pattern, value, at) =>
    typeof value === "string" && !new RegExp(pattern, "u").test(value) ? fail(at, `must match ${pattern}`) : [],
  minimum: (limit, value, at) =>
    typeof value === "number" && value < limit ? fail(at, `must be at least ${limit}`) : [],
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

function check(schema, value, at, root) {
  if (schema === true) return [];
  if (schema === false) return fail(at, "is not allowed here");
  return Object.entries(schema).flatMap(([keyword, rule]) => KEYWORDS[keyword](rule, value, at, { schema, root }));
}

/**
 * Validates `value` against a JSON Schema and returns every violation as `{ pointer, message }`.
 * Throws when the schema uses a keyword this interpreter does not implement.
 */
export function validateSchema(schema, value) {
  assertImplemented(schema, "#", schema);
  return check(schema, value, "", schema);
}
