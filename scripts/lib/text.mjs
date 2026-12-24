import { memberPointer } from "./pointer.mjs";

/** Every string in a JSON value, property names included, with a JSON pointer to where it sits. `isName` marks the names. */
export function* stringsIn(root) {
  const pending = [{ pointer: "", value: root }]; // a stack of our own, so no nesting depth can overflow it
  while (pending.length > 0) {
    const { pointer, name, value } = pending.pop();
    if (name !== undefined) yield { pointer, text: name, isName: true };
    if (typeof value === "string") yield { pointer, text: value, isName: false };
    else if (value !== null && typeof value === "object") {
      const isList = Array.isArray(value);
      for (const [key, child] of Object.entries(value).reverse()) {
        pending.push({ pointer: memberPointer(pointer, key), name: isList ? undefined : key, value: child });
      }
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

/**
 * Returns a test for folded texts: does the text spell out `id`, alone or inside prose or a longer
 * ID, but not as part of a longer word or number?
 */
export function mentionOf(id) {
  const needle = fold(id);
  const continues = (character) => character !== undefined && /[A-Z0-9]/.test(character);
  return (folded) => {
    for (let at = folded.indexOf(needle); at !== -1; at = folded.indexOf(needle, at + 1)) {
      if (!continues(folded[at - 1]) && !continues(folded[at + needle.length])) return true;
    }
    return false;
  };
}

/**
 * Returns a test for folded texts: does the text give `id` away? More lenient than `mentionOf`,
 * because "SN 260901", "SN/260901" and "sn260901" all disclose SN-260901 to anyone who reads them.
 * So does a long number without the rest, as in "units 260900, 260901 and 260904".
 */
export function disclosureOf(id) {
  const parts = fold(id).match(/[A-Z]+|[0-9]+/g) ?? [];
  const spellings = [parts.join("[^A-Z0-9]{0,3}"), ...parts.filter((part) => /^[0-9]{5,}$/.test(part))];
  const pattern = new RegExp(`(?<![A-Z0-9])(?:${spellings.join("|")})(?![A-Z0-9])`);
  return (folded) => parts.length > 0 && pattern.test(folded);
}

export const wordCount = (text) => text.trim().split(/\s+/).length;

/** One line of output, with characters that could move the cursor, start a new line or hide text shown as \uXXXX. */
export function printable(line) {
  const escape = (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`;
  return line.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (character) => character.split("").map(escape).join(""));
}
