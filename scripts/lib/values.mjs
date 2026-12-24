const DECIMAL = /^(?<sign>-?)(?<whole>\d+)(?:\.(?<fraction>\d+))?(?:e(?<exponent>[+-]\d+))?$/;
const TIMESTAMP =
  /^(?<minute>\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(?::(?<second>\d{2})(?:\.(?<fraction>\d+))?)?(?:Z|(?<sign>[+-])(?<offsetHours>[01]\d|2[0-3]):(?<offsetMinutes>[0-5]\d))$/;

/** A scalar, null, [] or {}: what an evidence path may end on, and the only thing a cited value can equal. */
export const isLeaf = (value) => value === null || typeof value !== "object" || Object.keys(value).length === 0;

/**
 * Rounds a number half-up (ties away from zero) to `places` decimals and returns it as an integer
 * count of the last place. Works on the decimal digits, so 1.005 to 2 places is 101, not 100.
 */
export function roundHalfUp(number, places) {
  const { sign, whole, fraction = "", exponent = "0" } = DECIMAL.exec(String(number)).groups;
  const digits = BigInt(whole + fraction);
  const dropped = fraction.length - Number(exponent) - places;
  const magnitude =
    dropped <= 0
      ? digits * 10n ** BigInt(-dropped)
      : (digits + 5n * 10n ** BigInt(dropped - 1)) / 10n ** BigInt(dropped);
  return sign === "-" ? -magnitude : magnitude;
}

/**
 * The instant named by an ISO 8601 date-time with an explicit offset, in a form that compares equal
 * for equal instants. Null for anything else, including impossible dates.
 */
export function instantOf(text) {
  const parts = TIMESTAMP.exec(text)?.groups;
  if (!parts) return null;
  const local = `${parts.minute}:${parts.second ?? "00"}`;
  const [year, month, ...rest] = local.split(/\D/).map(Number);
  const epochMs = Date.UTC(year, month - 1, ...rest);
  if (new Date(epochMs).toISOString().slice(0, 19) !== local) return null; // 30 February, 25:00
  const offsetSeconds = (Number(parts.offsetHours ?? 0) * 60 + Number(parts.offsetMinutes ?? 0)) * 60;
  const seconds = epochMs / 1000 - (parts.sign === "-" ? -offsetSeconds : offsetSeconds);
  return `${seconds}.${(parts.fraction ?? "").replace(/0+$/, "")}`;
}

/** The JSON type each question type is answered with, and when two answers count as the same. */
export const QUESTION_TYPES = {
  enum: {
    jsonType: "string",
    same: (given, expected) => given === expected,
  },
  record_id_set: {
    jsonType: "array",
    same: (given, expected) => {
      const wanted = new Set(expected);
      return new Set(given).size === wanted.size && given.every((id) => wanted.has(id));
    },
  },
  decimal: {
    jsonType: "number",
    same: (given, expected, question) =>
      roundHalfUp(given, question.decimal_places) === roundHalfUp(expected, question.decimal_places),
  },
  utc_timestamp: {
    jsonType: "string",
    same: (given, expected) => instantOf(given) !== null && instantOf(given) === instantOf(expected),
  },
};
