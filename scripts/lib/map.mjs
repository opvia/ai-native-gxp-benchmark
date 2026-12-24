/** A copy of an object with every value changed. */
export const mapValues = (object, change) =>
  Object.fromEntries(Object.entries(object).map(([name, value]) => [name, change(value, name)]));

/** A copy of a JSON value with every string changed, except property names. */
export function mapStrings(value, change) {
  if (typeof value === "string") return change(value);
  if (Array.isArray(value)) return value.map((item) => mapStrings(item, change));
  if (value !== null && typeof value === "object") return mapValues(value, (child) => mapStrings(child, change));
  return value;
}
