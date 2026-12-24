import { createHash } from "node:crypto";

/** JSON text with sorted object keys and no whitespace, so equal data always gives equal text. */
export function canonicalJson(value) {
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    const members = Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`);
    return `{${members.join(",")}}`;
  }
  return JSON.stringify(value);
}

/** SHA-256 hex of a record's content, leaving out its own `record_sha256`. */
export function hashRecord(record) {
  const { record_sha256: _stored, ...content } = record;
  return createHash("sha256").update(canonicalJson(content)).digest("hex");
}
