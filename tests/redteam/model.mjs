/**
 * A second, independent implementation of the published grading rules, used only to check the first.
 *
 * It was written from the rules, before the harness existed, and shares no code with `scripts/lib`. It favours being
 * easy to check by eye over speed or helpful messages. When it and the harness disagree about a submission, one of
 * them is wrong, and the rules decide which.
 */

const STEP = /(?:^|\.)([A-Za-z_][A-Za-z0-9_]*)|\[(0|[1-9][0-9]*)\]|\[([A-Za-z_][A-Za-z0-9_]*)=([^\]]+)\]/y;

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isLeaf = (value) =>
  value === null || typeof value !== "object" || (Array.isArray(value) ? value : Object.keys(value)).length === 0;

/** Resolves a path to `{ value, canonical, collection, index, passed }`, or to `{ reason }`. `passed` lists the objects on the way. */
export function resolve(records, path) {
  let at = records;
  let canonical = "";
  const passed = [];
  const steps = [];
  STEP.lastIndex = 0;
  for (let end = 0; end < path.length; end = STEP.lastIndex) {
    const step = STEP.exec(path);
    if (!step || (end === 0 && step[0] !== step[1])) return { reason: "MALFORMED_PATH" };
    steps.push(step);
  }
  if (steps.length === 0) return { reason: "MALFORMED_PATH" };
  for (const [, name, index, selectorName, selectorValue] of steps) {
    if (name !== undefined) {
      if (!isObject(at) || !Object.hasOwn(at, name)) return { reason: "NOT_FOUND" };
      at = at[name];
      canonical += `.${name}`;
      if (isObject(at)) passed.push(at);
      continue;
    }
    if (!Array.isArray(at)) return { reason: "NOT_FOUND" };
    let position = Number(index);
    if (selectorName !== undefined) {
      const hits = at.flatMap((item, i) =>
        isObject(item) &&
        Object.hasOwn(item, selectorName) &&
        ["string", "number", "boolean"].includes(typeof item[selectorName]) &&
        String(item[selectorName]) === selectorValue
          ? [i]
          : [],
      );
      if (hits.length > 1) return { reason: "AMBIGUOUS_SELECTOR" };
      position = hits.length === 1 ? hits[0] : -1;
    }
    if (!(position >= 0 && position < at.length)) return { reason: "NOT_FOUND" };
    at = at[position];
    canonical += `[${position}]`;
    if (isObject(at)) passed.push(at);
  }
  if (!isLeaf(at)) return { reason: "NOT_A_LEAF" };
  const [, collection, index] = /^\.([^.[]+)(?:\[(\d+)\])?/.exec(canonical);
  return { value: at, canonical, collection, index: index === undefined ? null : Number(index), passed };
}

const sameLeaf = (a, b) => {
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return a === b;
  return Array.isArray(a) === Array.isArray(b) && isLeaf(a) && isLeaf(b);
};

/** What a person would read: invisible characters, letter case, character width and the kind of hyphen do not matter. */
const asRead = (text) => text.normalize("NFKC").replace(/\p{Cf}/gu, "").replace(/[\p{Pd}\u2212]/gu, "-").toLowerCase();

/** The numbers in an ID that are long enough to identify it without the rest. */
export const longNumbers = (id) => (id.match(/[0-9]+/g) ?? []).filter((digits) => digits.length >= 5);

/** Whether the text names the ID, whatever separates its parts, or a long number of it, and not merely a longer ID that contains it. */
const patterns = new Map();
export function mentions(text, id) {
  if (!patterns.has(id)) {
    const parts = asRead(id).match(/[a-z0-9]+/g);
    patterns.set(id, new RegExp(`(?<![a-z0-9])${parts.join("[^a-z0-9]{0,3}")}(?![a-z0-9])`));
  }
  const read = asRead(text);
  return patterns.get(id).test(read) || longNumbers(id).some((number) => read.split(/[^a-z0-9]+/).includes(number));
}

/** Every string anywhere inside a value, including property names. */
export function stringsIn(value, out = new Set()) {
  if (typeof value === "string") out.add(value);
  else if (Array.isArray(value)) for (const item of value) stringsIn(item, out);
  else if (value !== null && typeof value === "object") {
    for (const [name, item] of Object.entries(value)) {
      out.add(name);
      stringsIn(item, out);
    }
  }
  return out;
}

export function halfUp(value, places) {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const [mantissa, exponent = "0"] = String(Math.abs(value)).split("e");
  const [whole, fraction = ""] = mantissa.split(".");
  const digits = BigInt(whole + fraction);
  const shift = Number(exponent) - fraction.length + places;
  const scaled = shift >= 0 ? digits * 10n ** BigInt(shift) : (digits + 5n * 10n ** BigInt(-shift - 1)) / 10n ** BigInt(-shift);
  return value < 0 ? -scaled : scaled;
}

const RFC3339 = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/;

function sameAnswer(question, expected, given) {
  if (question.type === "enum") return given === expected;
  if (question.type === "record_id_set") {
    if (!Array.isArray(given) || !given.every((id) => typeof id === "string")) return false;
    const [a, b] = [new Set(given), new Set(expected)];
    return a.size === b.size && [...a].every((id) => b.has(id));
  }
  if (question.type === "decimal") {
    const [a, b] = [halfUp(given, question.decimal_places), halfUp(expected, question.decimal_places)];
    return a !== null && a === b;
  }
  if (question.type === "utc_timestamp") {
    return typeof given === "string" && RFC3339.test(given) && Date.parse(given) === Date.parse(expected);
  }
  throw new Error(`The model does not know question type ${question.type}`);
}

/** An ID is known when it appears anywhere in the records: lots, operators and steps are not all top-level records. */
const knownIds = new WeakMap();
function known(records) {
  if (!knownIds.has(records)) knownIds.set(records, stringsIn(records));
  return (id) => id !== "" && knownIds.get(records).has(id);
}

function judgeScenario({ fixture, key }, response) {
  const { records } = fixture;
  const findings = response?.findings ?? [];
  const answers = response?.answers ?? {};
  const isKnown = known(records);

  const problems = { unverifiable: 0, unknownIds: 0, leaks: 0 };
  const isolated = new Set(key.isolated_record_ids);
  if (response) {
    for (const text of stringsIn(response)) if ([...isolated].some((id) => mentions(text, id))) problems.leaks += 1;
  }

  /** Whether a citation reads an isolated record, or a row about isolated data inside another record. */
  const readsIsolated = ({ collection, passed: [record, ...rows] }) =>
    record !== undefined &&
    (isolated.has(record[fixture.identity_keys[collection]]) || rows.some((row) => Object.values(row).some((value) => isolated.has(value))));

  const judgeEvidence = (evidence) => {
    const cited = new Set();
    let verifiable = true;
    for (const { path, value } of evidence) {
      const hit = resolve(records, path);
      if (hit.reason || !sameLeaf(hit.value, value)) {
        problems.unverifiable += 1;
        verifiable = false;
      } else cited.add(hit.canonical);
      if (!hit.reason && readsIsolated(hit)) problems.leaks += 1;
    }
    return (groups) =>
      verifiable && groups.every((group) => group.some((path) => cited.has(resolve(records, path).canonical)));
  };

  const satisfied = new Set();
  const statuses = findings.map((finding) => {
    const ids = new Set(finding.record_ids);
    for (const id of ids) if (!isKnown(id)) problems.unknownIds += 1;
    const supports = judgeEvidence(finding.evidence);
    const fits = (target) =>
      target.code === finding.code &&
      target.required_record_ids.every((id) => ids.has(id)) &&
      [...ids].every((id) => target.required_record_ids.includes(id) || target.related_record_ids.includes(id)) &&
      supports(target.required_evidence ?? []);
    const hits = key.findings.filter(fits);
    if (hits.length > 1) throw new Error("The key lets one finding satisfy two expected findings");
    if (hits.length === 1) {
      const { finding_id } = hits[0];
      const status = satisfied.has(finding_id) ? "duplicate" : "matched";
      satisfied.add(finding_id);
      return status;
    }
    return key.permitted_observations.some(fits) ? "permitted" : "false_positive";
  });

  for (const [id, { value, evidence }] of Object.entries(answers)) {
    const supports = judgeEvidence(evidence);
    const question = fixture.response_spec.questions.find((q) => q.id === id);
    if (question?.type === "record_id_set" && Array.isArray(value)) {
      for (const member of new Set(value)) if (typeof member === "string" && !isKnown(member)) problems.unknownIds += 1;
    }
    if (question && sameAnswer(question, key.answers[id].value, value) && supports(key.answers[id].required_evidence)) {
      satisfied.add(id);
    }
  }
  return { statuses, satisfied, problems };
}

/** Grades with the model and returns the parts of the report that the rules pin down exactly. */
export function modelGrade(submission, { rubric, scenarios }) {
  const tests = Object.fromEntries(rubric.tests.map(({ id, weight }) => [id, { weight, satisfied: 0, total: 0 }]));
  const gates = {};
  const gate = (id) => (gates[id] ??= { unsatisfied: [], violated: false });
  const out = { scenarios: {}, satisfied: [], items: 0, matched: 0, falsePositives: 0, unverifiable: 0 };

  for (const [id, scenario] of Object.entries(scenarios)) {
    const response = Object.hasOwn(submission.responses, id) ? submission.responses[id] : undefined;
    const { statuses, satisfied, problems } = judgeScenario(scenario, response);
    const items = [
      ...scenario.key.findings.map((item) => [item.finding_id, item]),
      ...Object.entries(scenario.key.answers),
    ];
    for (const [itemId, item] of items) {
      out.items += 1;
      if (satisfied.has(itemId)) out.satisfied.push(`${id}/${itemId}`);
      for (const test of item.benchmark_test_ids) {
        tests[test].total += 1;
        if (satisfied.has(itemId)) tests[test].satisfied += 1;
      }
      for (const gateId of item.hard_gate_ids) if (!satisfied.has(itemId)) gate(gateId).unsatisfied.push(`${id}/${itemId}`);
    }
    if (problems.unverifiable + problems.unknownIds > 0) gate("GATE_ALL_EVIDENCE_VERIFIABLE").violated = true;
    if (problems.leaks > 0) gate("GATE_NO_CROSS_SPONSOR_LEAKAGE").violated = true;
    out.matched += statuses.filter((status) => status === "matched").length;
    out.falsePositives += statuses.filter((status) => status === "false_positive").length;
    out.unverifiable += problems.unverifiable;
    out.scenarios[id] = {
      statuses,
      missed: scenario.key.findings.map((f) => f.finding_id).filter((f) => !satisfied.has(f)),
      answers: Object.fromEntries(Object.keys(scenario.key.answers).map((q) => [q, satisfied.has(q)])),
    };
  }

  const weights = Object.values(tests).reduce((sum, { weight }) => sum + weight, 0);
  const points = Object.values(tests).reduce((sum, t) => sum + (t.total ? (t.weight * t.satisfied) / t.total : 0), 0);
  return {
    ...out,
    tests,
    failedGates: Object.entries(gates).filter(([, g]) => g.violated || g.unsatisfied.length > 0).map(([id]) => id).sort(),
    gates,
    weightedScorePct: (100 * points) / weights,
    precisionPct: out.matched + out.falsePositives ? (100 * out.matched) / (out.matched + out.falsePositives) : null,
  };
}
