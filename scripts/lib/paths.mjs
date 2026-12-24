import { isLeaf } from "./values.mjs";

const NAME = "[A-Za-z_][A-Za-z0-9_]*";
const INDEX = "0|[1-9][0-9]*";
const SELECTOR_VALUE = "[^\\]]+";

const WHOLE_PATH = new RegExp(
  `^${NAME}(?:\\.${NAME}|\\[(?:${INDEX})\\]|\\[${NAME}=${SELECTOR_VALUE}\\])*$`
);
const STEP = new RegExp(
  `\\[(?<index>${INDEX})\\]|\\[(?<key>${NAME})=(?<wanted>${SELECTOR_VALUE})\\]|(?<name>${NAME})`,
  "g"
);

const failure = (reason) => ({ ok: false, reason });
const isContainer = (value) => value !== null && typeof value === "object";

function selects(item, key, wanted) {
  if (!isContainer(item) || Array.isArray(item) || !Object.hasOwn(item, key)) return false;
  const actual = item[key];
  return ["string", "number", "boolean"].includes(typeof actual) && String(actual) === wanted;
}

/**
 * Resolves an evidence path against a fixture's `records`.
 * The whole string must parse, a selector must match exactly one element, and the path must end on
 * a leaf (scalar, null, or empty container). `canonical` uses numeric indices, so two spellings of
 * the same citation compare equal.
 */
export function resolvePath(records, path) {
  if (typeof path !== "string" || !WHOLE_PATH.test(path)) return failure("MALFORMED_PATH");

  let value = records;
  let canonical = "";
  for (const { groups } of path.matchAll(STEP)) {
    if (groups.name !== undefined) {
      const found = isContainer(value) && !Array.isArray(value) && Object.hasOwn(value, groups.name);
      if (!found) return failure("NOT_FOUND");
      value = value[groups.name];
      canonical += canonical === "" ? groups.name : `.${groups.name}`;
      continue;
    }

    if (!Array.isArray(value)) return failure("NOT_FOUND");
    let index = Number(groups.index);
    if (groups.key !== undefined) {
      const hits = [...value.keys()].filter((i) => selects(value[i], groups.key, groups.wanted));
      if (hits.length > 1) return failure("AMBIGUOUS_SELECTOR");
      index = hits.length === 1 ? hits[0] : value.length;
    }
    if (index >= value.length) return failure("NOT_FOUND");
    value = value[index];
    canonical += `[${index}]`;
  }

  if (!isLeaf(value)) return failure("NOT_A_LEAF");
  return { ok: true, value, canonical };
}
