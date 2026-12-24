import { memberPointer } from "./pointer.mjs";

/** Every string in a JSON value, property names included, with a JSON pointer to where it sits. */
export function* stringsIn(value, pointer = "") {
  if (typeof value === "string") {
    yield { pointer, text: value };
  } else if (value !== null && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      const at = memberPointer(pointer, key);
      if (!Array.isArray(value)) yield { pointer: at, text: key };
      yield* stringsIn(child, at);
    }
  }
}

/** Removes differences a reader would not see: case, dash variants, invisible characters. */
export function fold(text) {
  if (/^[\x20-\x7e]*$/.test(text)) return text.toUpperCase();
  return text
    .normalize("NFKC")
    .replace(/\p{Cf}/gu, "")
    .replace(/[\p{Pd}\u2212]/gu, "-")
    .toUpperCase();
}

/** Whether `text` names `id`, alone or inside prose or a longer ID, but not as part of a longer word or number. */
export function mentions(text, id) {
  const haystack = fold(text);
  const needle = fold(id);
  const continues = (character) => character !== undefined && /[A-Z0-9]/.test(character);
  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + 1)) {
    if (!continues(haystack[at - 1]) && !continues(haystack[at + needle.length])) return true;
  }
  return false;
}
