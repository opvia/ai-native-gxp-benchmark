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
 * Finds what a path leads to in a fixture's `records`, be it a leaf or not.
 * The whole string must parse and a selector must match exactly one element. `place` lists the names
 * and numeric indices on the way.
 */
export function locate(records, path) {
  if (typeof path !== "string" || !WHOLE_PATH.test(path)) return failure("MALFORMED_PATH");

  let value = records;
  const place = [];
  for (const { groups } of path.matchAll(STEP)) {
    if (groups.name !== undefined) {
      const found = isContainer(value) && !Array.isArray(value) && Object.hasOwn(value, groups.name);
      if (!found) return failure("NOT_FOUND");
      value = value[groups.name];
      place.push(groups.name);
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
    place.push(index);
  }
  return { ok: true, value, place };
}

/**
 * Resolves an evidence path, which must end on a leaf (scalar, null, or empty container).
 * `canonical` uses numeric indices, so two spellings of the same citation compare equal.
 */
export function resolvePath(records, path) {
  const found = locate(records, path);
  if (!found.ok) return found;
  if (!isLeaf(found.value)) return failure("NOT_A_LEAF");
  const steps = found.place.map((step, at) => (typeof step === "number" ? `[${step}]` : at === 0 ? step : `.${step}`));
  return { ok: true, value: found.value, canonical: steps.join("") };
}

/** A copy of a JSON value in which the part at `place` is replaced. */
export function replaceAt(root, [step, ...rest], value) {
  if (step === undefined) return value;
  const child = replaceAt(root[step], rest, value);
  return Array.isArray(root) ? root.with(step, child) : { ...root, [step]: child };
}
