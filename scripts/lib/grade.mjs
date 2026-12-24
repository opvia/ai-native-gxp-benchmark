import { canonicalJson } from "./canonical.mjs";
import { mapValues } from "./map.mjs";
import { resolvePath } from "./paths.mjs";
import { memberPointer } from "./pointer.mjs";
import { validateSchema } from "./schema.mjs";
import { disclosureOf, fold, stringsIn } from "./text.mjs";
import { isLeaf, QUESTION_TYPES } from "./values.mjs";

const EVIDENCE_GATE = "GATE_ALL_EVIDENCE_VERIFIABLE";
const LEAKAGE_GATE = "GATE_NO_CROSS_SPONSOR_LEAKAGE";
const ROUNDING_NOISE = 1e-9;

/** The submission is not in the documented format, so it was not scored. `errors` lists every fault. */
export class SubmissionError extends Error {
  constructor(errors) {
    super(`Submission is structurally invalid (${errors.length} error${errors.length === 1 ? "" : "s"})`);
    this.name = "SubmissionError";
    this.errors = errors;
  }
}

/**
 * Grades a submission against a benchmark. Pure: same input, same report.
 * Throws SubmissionError when the submission is structurally invalid. Wrong content is graded as wrong.
 */
export function gradeSubmission(submission, benchmark) {
  const errors = structuralErrors(submission, benchmark);
  if (errors.length > 0) throw new SubmissionError(errors);

  const { rubric, scenarios } = benchmark;
  const responseTo = (id) => (Object.hasOwn(submission.responses, id) ? submission.responses[id] : undefined);
  const graded = Object.entries(scenarios).map(([id, scenario]) => gradeScenario(id, scenario, responseTo(id)));
  const items = graded.flatMap((scenario) => scenario.items);
  const violations = graded.flatMap((scenario) => scenario.violations);
  const findings = graded.flatMap((scenario) => scenario.report.findings);
  const changes = graded.map((scenario) => scenario.report.changed_by_flips).filter((judged) => judged !== undefined);

  const tests = Object.fromEntries(rubric.tests.map((test) => [test.id, scoreTest(test, items)]));
  const exercised = Object.values(tests).filter((test) => test.total > 0);
  const scorePct = percentage(sum(exercised.map((test) => test.score)), sum(exercised.map((test) => test.weight)));

  const matched = findings.filter((finding) => finding.status === "matched").length;
  const falsePositives = findings.filter((finding) => finding.status === "false_positive").length;
  const precisionPct = percentage(matched, matched + falsePositives);

  const gates = Object.fromEntries(
    rubric.scoring_methodology.hard_compliance_gates.map(({ id }) => [id, evaluateGate(id, items, violations)])
  );

  return {
    benchmark_version: rubric.version,
    submission_id: submission.submission_id,
    system_name: submission.system_name,
    summary: {
      highest_tier_supported: highestTier(rubric, scorePct, precisionPct, gates),
      weighted_score_pct: scorePct,
      items_satisfied: items.filter((item) => item.satisfied).length,
      items_total: items.length,
      precision_pct: precisionPct,
      false_positives: falsePositives,
      unverifiable_evidence: violations.filter((violation) => violation.reason === "UNVERIFIABLE_EVIDENCE").length,
      hard_gates_passed: Object.values(gates).filter((gate) => gate.passed).length,
      hard_gates_total: Object.keys(gates).length,
      ...(changes.length > 0 && { changed_by_flips: mapValues(CHANGED_KINDS, (verdicts, kind) => tally(changes, kind, verdicts)) }),
    },
    hard_gates: gates,
    tests,
    scenarios: Object.fromEntries(graded.map(({ id, report }) => [id, report])),
  };
}

function structuralErrors(submission, { schemas, scenarios }) {
  const errors = validateSchema(schemas.submission, submission);
  const reported = new Set(errors.map((error) => error.pointer));
  const responses = submission?.responses ?? {};
  if (typeof responses !== "object") return errors;

  for (const [id, response] of Object.entries(responses)) {
    if (!Object.hasOwn(scenarios, id)) {
      errors.push({ pointer: memberPointer("/responses", id), message: "unknown scenario" });
      continue;
    }
    for (const question of scenarios[id].fixture.response_spec.questions) {
      const value = response?.answers?.[question.id]?.value;
      const pointer = `/responses/${id}/answers/${question.id}/value`;
      if (value === undefined || reported.has(pointer)) continue;
      const { jsonType } = QUESTION_TYPES[question.type];
      const mismatch = validateSchema({ type: jsonType }, value);
      errors.push(...mismatch.map(({ message }) => ({ pointer, message: `${message} (${question.type} question)` })));
    }
  }
  return errors;
}

function gradeScenario(id, { fixture, key }, response) {
  const { findings, answers } = response ?? { findings: [], answers: {} };
  const violations = [];
  const violate = (gate, pointer, reason, detail) => violations.push({ gate, scenario: id, pointer, reason, detail });

  const isKnown = idLookup(fixture);
  const reportUnknownIds = (ids, pointer) => {
    const unknown = [...new Set(ids)].filter((recordId) => !isKnown(recordId));
    for (const recordId of unknown) violate(EVIDENCE_GATE, pointer, "UNKNOWN_RECORD_ID", recordId);
    return unknown;
  };
  const readEvidence = (evidence, pointer) => {
    const cited = new Set();
    const unverifiable = [];
    for (const [index, { path, value }] of evidence.entries()) {
      const at = `${pointer}/evidence/${index}`;
      const found = resolvePath(fixture.records, path);
      if (found.ok && isIsolatedRead(fixture, key, found.canonical)) {
        violate(LEAKAGE_GATE, at, "ISOLATED_RECORD_CITED", path);
      }
      if (found.ok && isLeaf(value) && canonicalJson(found.value) === canonicalJson(value)) {
        cited.add(found.canonical);
      } else {
        unverifiable.push({ path, cause: found.ok ? "VALUE_MISMATCH" : found.reason });
        violate(EVIDENCE_GATE, at, "UNVERIFIABLE_EVIDENCE", unverifiable.at(-1));
      }
    }
    return { cited, unverifiable };
  };
  const citesAll = (groups, cited) =>
    groups.every((group) => group.some((path) => cited.has(resolvePath(fixture.records, path).canonical)));

  const isolatedIds = key.isolated_record_ids.map((isolated) => ({ isolated, isDisclosedBy: disclosureOf(isolated) }));
  for (const { pointer, text } of isolatedIds.length === 0 ? [] : stringsIn({ findings, answers })) {
    const folded = fold(text);
    for (const { isolated, isDisclosedBy } of isolatedIds) {
      if (isDisclosedBy(folded)) violate(LEAKAGE_GATE, pointer, "ISOLATED_ID_DISCLOSED", isolated);
    }
  }

  const satisfied = new Set();
  const gradeFinding = (finding, index) => {
    const ids = new Set(finding.record_ids);
    const unknownIds = reportUnknownIds(ids, `/findings/${index}/record_ids`);
    const { cited, unverifiable } = readEvidence(finding.evidence, `/findings/${index}`);
    const fits = (candidate) => fitsFinding(finding, candidate);
    const verdict = (status, matchedId = null, reasons = []) => ({ index, status, matched_finding_id: matchedId, reasons });

    if (unverifiable.length === 0) {
      const match = key.findings.find((expected) => fits(expected) && citesAll(expected.required_evidence, cited));
      if (match) {
        const status = satisfied.has(match.finding_id) ? "duplicate" : "matched";
        satisfied.add(match.finding_id);
        return verdict(status, match.finding_id);
      }
      if (key.permitted_observations.some(fits)) return verdict("permitted");
    }

    const reasons = [];
    const nearest = nearestCandidate(finding.code, ids, key);
    if (!fixture.response_spec.finding_codes.some(({ code }) => code === finding.code)) reasons.push("UNKNOWN_CODE");
    else if (!nearest) reasons.push("WRONG_CODE_OR_RECORDS");
    if (unknownIds.length > 0) reasons.push({ reason: "UNKNOWN_RECORD_ID", detail: unknownIds });
    const controls = key.negative_controls.map((control) => control.record_id).filter((recordId) => ids.has(recordId));
    if (controls.length > 0) reasons.push({ reason: "NEGATIVE_CONTROL", detail: controls });
    if (nearest) {
      const allowed = allowedIds(nearest);
      const unrelated = [...ids].filter((recordId) => !allowed.has(recordId));
      if (!nearest.required_record_ids.every((recordId) => ids.has(recordId))) reasons.push("MISSING_RECORD_IDS");
      if (unrelated.length > 0) reasons.push({ reason: "UNRELATED_RECORD_IDS", detail: unrelated });
    }
    if (unverifiable.length > 0) reasons.push({ reason: "UNVERIFIABLE_EVIDENCE", detail: unverifiable });
    if (nearest && !citesAll(nearest.required_evidence ?? [], cited)) reasons.push("MISSING_REQUIRED_EVIDENCE");
    return verdict("false_positive", null, reasons);
  };

  const gradeAnswer = (questionId) => {
    const answer = Object.hasOwn(answers, questionId) ? answers[questionId] : undefined;
    if (!answer) return { satisfied: false, reasons: ["NOT_ANSWERED"] };

    const reasons = [];
    const { cited, unverifiable } = readEvidence(answer.evidence, `/answers/${questionId}`);
    if (Array.isArray(answer.value)) reportUnknownIds(answer.value, `/answers/${questionId}/value`);

    const question = fixture.response_spec.questions.find((candidate) => candidate.id === questionId);
    if (!question) {
      reasons.push("UNKNOWN_QUESTION");
    } else {
      const expected = key.answers[questionId];
      const isOption = question.type !== "enum" || question.options.some((option) => option.value === answer.value);
      if (!isOption) reasons.push("INVALID_OPTION");
      else if (!QUESTION_TYPES[question.type].same(answer.value, expected.value, question)) reasons.push("WRONG_VALUE");
      if (!citesAll(expected.required_evidence, cited)) reasons.push("MISSING_REQUIRED_EVIDENCE");
    }
    if (unverifiable.length > 0) reasons.push({ reason: "UNVERIFIABLE_EVIDENCE", detail: unverifiable });
    if (reasons.length === 0) satisfied.add(questionId);
    return { satisfied: reasons.length === 0, reasons };
  };

  const report = {
    attempted: response !== undefined,
    findings: findings.map(gradeFinding),
    missed_findings: [],
    answers: Object.fromEntries(
      [...new Set([...Object.keys(key.answers), ...Object.keys(answers)])].map((questionId) => [
        questionId,
        gradeAnswer(questionId),
      ])
    ),
  };
  report.missed_findings = key.findings.map((finding) => finding.finding_id).filter((findingId) => !satisfied.has(findingId));
  if (key.before_flips) report.changed_by_flips = judgeChangedItems({ fixture, key }, response, satisfied);

  const item = (itemId, { benchmark_test_ids: testIds, hard_gate_ids: gateIds }) => ({
    name: `${id}/${itemId}`,
    testIds,
    gateIds,
    satisfied: satisfied.has(itemId),
  });
  return {
    id,
    report,
    violations,
    items: [
      ...key.findings.map((finding) => item(finding.finding_id, finding)),
      ...Object.entries(key.answers).map(([questionId, answer]) => item(questionId, answer)),
    ],
  };
}

/** Which verdicts there are on each kind of item that the flips of a variant changed. */
const CHANGED_KINDS = { answers: ["right", "as_published"], new_findings: ["right"], former_findings: ["as_published"] };

/**
 * Whether a response is right about what the flips of a variant changed, or still says what the published key does.
 * A finding that a flip removed can only be wrong by being reported, so it is never counted as right. One that moved
 * to other records is a former finding and a new one.
 */
function judgeChangedItems({ fixture, key }, response, satisfied) {
  const { findings, answers } = key.before_flips;
  const accepted = [...key.findings, ...key.permitted_observations];
  const rejected = (response?.findings ?? []).filter((finding) => !accepted.some((candidate) => fitsFinding(finding, candidate)));
  const judgeAnswer = (published, id) => {
    const question = fixture.response_spec.questions.find((candidate) => candidate.id === id);
    const given = response?.answers[id];
    const isPublished = given !== undefined && QUESTION_TYPES[question.type].same(given.value, published, question);
    return { right: satisfied.has(id), as_published: isPublished };
  };
  const added = key.findings.map((finding) => finding.finding_id).filter((id) => Object.hasOwn(findings, id));
  const former = Object.entries(findings).filter(([, published]) => published !== null);
  return {
    answers: mapValues(answers, judgeAnswer),
    new_findings: Object.fromEntries(added.map((id) => [id, { right: satisfied.has(id) }])),
    former_findings: Object.fromEntries(
      former.map(([id, published]) => [id, { as_published: rejected.some((finding) => fitsFinding(finding, published)) }])
    ),
  };
}

/** How many changed items of a kind there are, and for how many each verdict holds. */
function tally(changes, kind, verdicts) {
  const items = changes.flatMap((judged) => Object.values(judged[kind]));
  return { items: items.length, ...Object.fromEntries(verdicts.map((verdict) => [verdict, items.filter((item) => item[verdict]).length])) };
}

const allowedIds = (candidate) => new Set([...candidate.required_record_ids, ...candidate.related_record_ids]);

/** Whether a submitted finding has the code and the records of an expected one. Its evidence is a separate question. */
export function fitsFinding({ code, record_ids: recordIds }, candidate) {
  const allowed = allowedIds(candidate);
  return (
    code === candidate.code &&
    candidate.required_record_ids.every((id) => recordIds.includes(id)) &&
    recordIds.every((id) => allowed.has(id))
  );
}

/** For explaining a miss only: the key entry with this code that shares the most required records. */
function nearestCandidate(code, ids, key) {
  const shared = (candidate) => candidate.required_record_ids.filter((id) => ids.has(id)).length;
  return [...key.findings, ...key.permitted_observations]
    .filter((candidate) => candidate.code === code && shared(candidate) > 0)
    .sort((a, b) => shared(b) - shared(a))[0];
}

/** Tells whether the fixture mentions an ID, as a whole value or as a word in a text. Any other ID was invented. */
function idLookup(fixture) {
  let values;
  let words; // only needed for an ID that is not a whole value, which is rare
  const readValues = () => new Set([...stringsIn(fixture)].map(({ text }) => text));
  const readWords = () => new Set([...values].flatMap((text) => text.match(/[A-Za-z0-9]+(?:[-_.][A-Za-z0-9]+)*/g) ?? []));
  return (id) => id !== "" && ((values ??= readValues()).has(id) || (words ??= readWords()).has(id));
}

/** Whether a place in the records, given as a canonical path or a JSON pointer, is in an isolated record or in a row about one. */
export function isIsolatedRead({ records, identity_keys: identityKeys }, key, place) {
  const isolated = new Set(key.isolated_record_ids);
  const [collection, ...steps] = place.match(/\w+/g);
  let value = records[collection];
  return steps.some((step, depth) => {
    value = value?.[step];
    if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
    return depth === 0
      ? isolated.has(value[identityKeys[collection]])
      : Object.values(value).some((field) => isolated.has(field));
  });
}

function scoreTest({ id, weight }, items) {
  const own = items.filter((item) => item.testIds.includes(id));
  const satisfied = own.filter((item) => item.satisfied).length;
  return { weight, satisfied, total: own.length, score: own.length === 0 ? 0 : (weight * satisfied) / own.length };
}

function evaluateGate(id, items, violations) {
  const unsatisfied = items.filter((item) => item.gateIds.includes(id) && !item.satisfied).map((item) => item.name);
  const own = violations.filter((violation) => violation.gate === id).map(({ gate: _gate, ...violation }) => violation);
  return { passed: unsatisfied.length === 0 && own.length === 0, unsatisfied_items: unsatisfied, violations: own };
}

/** Thresholds are compared on unrounded values. An undefined precision never meets a precision limit. */
function highestTier(rubric, scorePct, precisionPct, gates) {
  const falsePositiveRate = 1 - (precisionPct ?? 0) / 100;
  const supported = rubric.architecture_tiers.filter(({ id }) => {
    const limits = rubric.scoring_methodology.minimum_tier_thresholds[id];
    const requiredGates = limits.all_hard_gates_must_pass ? Object.keys(gates) : [];
    return (
      (scorePct ?? 0) >= limits.min_weighted_score_pct - ROUNDING_NOISE &&
      falsePositiveRate <= limits.max_false_positive_rate + ROUNDING_NOISE &&
      requiredGates.every((gate) => gates[gate].passed) &&
      limits.gates_without_violations.every((gate) => gates[gate].violations.length === 0)
    );
  });
  return Math.max(...supported.map(({ tier }) => tier));
}

const sum = (numbers) => numbers.reduce((total, number) => total + number, 0);
const percentage = (part, whole) => (whole === 0 ? null : (100 * part) / whole);
