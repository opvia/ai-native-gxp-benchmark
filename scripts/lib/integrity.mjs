import { hashRecord } from "./canonical.mjs";
import { gradeSubmission, isIsolatedRead, SubmissionError } from "./grade.mjs";
import { resolvePath } from "./paths.mjs";
import { validateSchema } from "./schema.mjs";
import { disclosureOf, fold, mentionOf, stringsIn, wordCount } from "./text.mjs";
import { instantOf, QUESTION_TYPES } from "./values.mjs";

const MIN_DISTRACTOR_CODES = 3;
/** In what share of pairs the right entry of a list may be longer than a wrong one. At a half, length says nothing. */
const LONGER_SHARE = { min: 0.25, max: 0.75 };
/** A phrase needs two long words. Entries share grammar such as "that the method" by chance. */
const PHRASE = { words: 3, longWords: 2, isLong: (word) => word.length >= 5, minEntries: 3 };
const MIN_RATIONALE_WORDS = 5;
const MAX_NAME_WORDS = 8;
const EM_DASH = "\u2014";
const FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Checks every repository rule a machine can check and returns `[{ scenario, message }]`, empty when
 * the benchmark is sound. `scenario` is null for rules about the benchmark as a whole.
 */
export function checkBenchmark(benchmark) {
  const problems = [];
  /** Records the messages and tells whether there were none. */
  const collect = (scenario, messages) => {
    const found = [...messages].map((message) => ({ scenario, message }));
    problems.push(...found);
    return found.length === 0;
  };

  const { rubric, registry, schemas, scenarios } = benchmark;
  collect(null, emDashes({ rubric, registry, schemas }));
  collect(null, checkRubric(rubric));
  collect(null, checkCitations(rubric.tests.map((test) => ({ name: test.id, ...test })), registry));

  const wellFormed = [];
  for (const [id, scenario] of Object.entries(scenarios)) {
    collect(id, emDashes(scenario));
    // The other checks read every field, so they need well-formed files.
    if (!collect(id, checkShape(id, scenario, schemas))) continue;
    wellFormed.push([id, scenario]);
    collect(id, checkCitations(items(scenario.key), registry));
    const sound = [
      checkRecords(scenario),
      checkResponseSpec(scenario),
      checkKey(id, scenario, rubric),
      checkAnswerLeaks(scenario),
    ].map((messages) => collect(id, messages));
    // Grading means nothing until the scenario itself is sound.
    if (sound.every(Boolean)) collect(id, checkReference(id, scenario, benchmark));
  }
  collect(null, checkGateDescriptions(rubric, wellFormed));
  if (wellFormed.length === Object.keys(scenarios).length) {
    collect(null, checkCoverage(rubric, wellFormed));
    collect(null, checkOptionLengths(wellFormed.flatMap(([, scenario]) => optionLengths(scenario))));
  }
  return problems;
}

const items = ({ findings, answers }) => [
  ...findings.map((finding) => ({ name: finding.finding_id, ...finding })),
  ...Object.entries(answers).map(([questionId, answer]) => ({ name: questionId, ...answer })),
];
const gatesOf = (rubric) => rubric.scoring_methodology.hard_compliance_gates;
const quote = (value) => JSON.stringify(value);
const foldedStringsIn = (value) => [...stringsIn(value)].map(({ pointer, text }) => ({ pointer, folded: fold(text) }));

function* duplicates(values, what) {
  const seen = new Set();
  for (const value of values) {
    if (seen.has(value)) yield `duplicate ${what} ${quote(value)}`;
    seen.add(value);
  }
}

function* emDashes(part) {
  for (const { pointer, text } of stringsIn(part)) {
    if (text.includes(EM_DASH)) yield `em dash at ${pointer}`;
  }
}

function* checkShape(id, scenario, schemas) {
  for (const part of ["fixture", "key"]) {
    for (const { pointer, message } of validateSchema(schemas[part], scenario[part])) {
      yield `${part}${pointer}: ${message}`;
    }
  }
  for (const part of ["fixture", "key", "reference"]) {
    if (scenario[part]?.fixture_id !== id) yield `${part}: fixture_id must be ${quote(id)}, like the file name`;
  }
}

function* checkRecords({ fixture, key }) {
  const { records, identity_keys: identityKeys } = fixture;
  const mismatchExpected = new Set(key.intentional_hash_mismatches);
  const identities = [];

  for (const collection of Object.keys(identityKeys)) {
    if (!Object.hasOwn(records, collection)) yield `identity_keys names ${collection}, which is not in records`;
  }
  for (const [collection, entries] of Object.entries(records)) {
    if (!Object.hasOwn(identityKeys, collection)) {
      yield `records.${collection} has no entry in identity_keys`;
      continue;
    }
    for (const [index, record] of entries.entries()) {
      const identity = record[identityKeys[collection]];
      if (typeof identity !== "string" || !/^[^\]]+$/.test(identity)) {
        yield `records.${collection}[${index}].${identityKeys[collection]} must be a non-empty string without "]"`;
        continue;
      }
      identities.push(identity);
      const hashMatches = record.record_sha256 === hashRecord(record);
      if (!hashMatches && !mismatchExpected.has(identity)) {
        yield `record_sha256 of ${identity} does not match its content; run scripts/stamp-hashes.mjs`;
      }
      if (hashMatches && mismatchExpected.has(identity)) {
        yield `${identity} is listed in intentional_hash_mismatches but its record_sha256 is correct`;
      }
    }
  }
  yield* duplicates(identities, "identity value");
  for (const identity of mismatchExpected) {
    if (!identities.includes(identity)) yield `intentional_hash_mismatches names unknown record ${identity}`;
  }
  for (const name of new Set(fieldNames(records))) {
    if (!FIELD_NAME.test(name)) yield `field name ${quote(name)} cannot be cited by an evidence path`;
  }
}

function* fieldNames(value) {
  if (value === null || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    if (!Array.isArray(value)) yield key;
    yield* fieldNames(child);
  }
}

function* checkResponseSpec({ fixture, key }) {
  const { finding_codes: codes, questions } = fixture.response_spec;
  if (instantOf(fixture.scenario.as_of_utc) === null) yield "scenario.as_of_utc is not a real date and time";
  yield* duplicates(codes.map(({ code }) => code), "finding code");
  yield* duplicates(questions.map((question) => question.id), "question ID");
  yield* unsorted(codes.map(({ code }) => code), "finding_codes");
  for (const { id, options = [] } of questions) {
    const values = options.map(({ value }) => value);
    yield* duplicates(values, `option in ${id}`);
    yield* unsorted(values, `options of ${id}`);
  }

  if (codes.length === 0 && questions.length === 0) yield "response_spec needs finding codes or questions";
  const used = new Set([...key.findings, ...key.permitted_observations].map(({ code }) => code));
  const real = codes.filter(({ code }) => used.has(code));
  const distractors = codes.filter(({ code }) => !used.has(code));
  if (codes.length > 0 && distractors.length < MIN_DISTRACTOR_CODES) {
    yield `finding_codes needs at least ${MIN_DISTRACTOR_CODES} distractors, has ${distractors.length}`;
  }
  yield* checkCodeLengths(real, distractors);
  yield* checkPhrases(real, distractors);
}

/** Plain code-unit order, the same on every machine. */
function* unsorted(values, what) {
  const at = values.findIndex((value, index) => index > 0 && value < values[index - 1]);
  if (at !== -1) yield `${what} must be sorted: ${quote(values[at])} follows ${quote(values[at - 1])}`;
}

const percent = (share) => `${Number((share * 100).toFixed(1))}%`;

/** Takes pairs of word counts, the right entry's first. Counts how often the right one is longer. A tie counts half. */
export const countLonger = (pairs) => pairs.reduce((total, [right, wrong]) => total + (Math.sign(right - wrong) + 1) / 2, 0);

/** How often the right one is longer, or null when that is unremarkable. */
function tellingShare(pairs) {
  if (pairs.length === 0) return null;
  const share = countLonger(pairs) / pairs.length;
  const { min, max } = LONGER_SHARE;
  return share < min || share > max ? `in ${percent(share)} of pairs, allowed is ${percent(min)} to ${percent(max)}` : null;
}

/** Someone who picks the longest entries must not find the real codes. The total can tell even when no single text does. */
function* checkCodeLengths(real, distractors) {
  const texts = [
    ["meaning", ({ meaning }) => meaning],
    ["record_ids", ({ record_ids }) => record_ids],
    ["must_cite", ({ must_cite }) => must_cite],
    ["all three texts", ({ meaning, record_ids, must_cite }) => `${meaning} ${record_ids} ${must_cite}`],
  ];
  for (const [name, textOf] of texts) {
    const countsOf = (entries) => entries.map((entry) => wordCount(textOf(entry))).sort((a, b) => a - b);
    const [ours, others] = [countsOf(real), countsOf(distractors)];
    const share = tellingShare(ours.flatMap((count) => others.map((other) => [count, other])));
    if (share !== null) {
      yield `finding_codes: counting words in ${name}, a real code is longer than a distractor ${share} (real ${ours.join(", ")}; distractors ${others.join(", ")})`;
    }
  }
}

/** The word counts of the right option and of each wrong one, for every question of a scenario. */
export const optionLengths = ({ fixture, key }) =>
  fixture.response_spec.questions.flatMap(({ id, options = [] }) => {
    const right = options.find(({ value }) => value === key.answers[id]?.value);
    const others = right ? options.filter((option) => option !== right) : [];
    return others.map((other) => [wordCount(right.meaning), wordCount(other.meaning)]);
  });

/** Judged over all questions: a rule that no right option may be the longest of its list would itself rule options out. */
export function* checkOptionLengths(pairs) {
  const share = tellingShare(pairs);
  if (share !== null) yield `enum options: counting words in meaning, the right option is longer than a wrong one ${share}`;
}

/** A phrase that most distractors share, and no real code uses, marks them all. The same holds the other way round. */
function* checkPhrases(real, distractors) {
  const phrasesOf = ({ meaning, record_ids, must_cite }) =>
    new Set(
      [meaning, record_ids, must_cite].flatMap((text) => {
        const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
        const starts = Math.max(1, words.length - PHRASE.words + 1);
        return Array.from({ length: starts }, (_, at) => words.slice(at, at + PHRASE.words))
          .filter((phrase) => phrase.filter(PHRASE.isLong).length >= PHRASE.longWords)
          .map((phrase) => phrase.join(" "));
      })
    );
  const phrases = { "real codes": real.map(phrasesOf), distractors: distractors.map(phrasesOf) };
  for (const [who, whom] of [["distractors", "real codes"], ["real codes", "distractors"]]) {
    const entries = phrases[who];
    const usedBy = (phrase) => entries.filter((entry) => entry.has(phrase)).length;
    const telling = [...new Set(entries.flatMap((entry) => [...entry]))]
      .filter((phrase) => usedBy(phrase) >= PHRASE.minEntries && usedBy(phrase) > entries.length / 2)
      .filter((phrase) => !phrases[whom].some((entry) => entry.has(phrase)))
      .map((phrase) => `${quote(phrase)} (${usedBy(phrase)} of ${entries.length})`);
    if (telling.length > 0) yield `finding_codes: only ${who} say ${telling.join(", ")}, which tells them from ${whom}`;
  }
}

function* checkKey(id, { fixture, key }, rubric) {
  const { records } = fixture;
  const recorded = new Set([...stringsIn(records)].map(({ text }) => text));
  const codes = new Set(fixture.response_spec.finding_codes.map(({ code }) => code));
  const controls = new Set(key.negative_controls.map((control) => control.record_id));
  const testIds = new Set(rubric.tests.map((test) => test.id));
  const gates = new Map(gatesOf(rubric).map((gate) => [gate.id, gate]));
  const missingId = (recordId) => `${quote(recordId)}, which is not a value in records`;

  if (items(key).length === 0) yield "key has no findings and no answers, so nothing is graded";
  yield* duplicates(key.findings.map((finding) => finding.finding_id), "finding ID");
  yield* duplicates(key.negative_controls.map((control) => control.record_id), "negative control");

  for (const item of items(key)) {
    for (const testId of item.benchmark_test_ids) {
      if (!testIds.has(testId)) yield `${item.name}: unknown benchmark test ${testId}`;
    }
    for (const gateId of item.hard_gate_ids) {
      if (!gates.has(gateId)) yield `${item.name}: unknown hard gate ${gateId}`;
      else if (gates.get(gateId).automatic) yield `${item.name}: ${gateId} is automatic and never attached to items`;
    }
    for (const path of item.required_evidence.flat()) {
      const found = resolvePath(records, path);
      if (!found.ok) yield `${item.name}: evidence path ${path} fails with ${found.reason}`;
    }
  }

  const permitted = key.permitted_observations.map((entry, index) => ({ name: `permitted_observations[${index}]`, ...entry }));
  const claims = [...key.findings.map((finding) => ({ name: finding.finding_id, ...finding })), ...permitted];
  for (const claim of claims) {
    const listed = [...claim.required_record_ids, ...claim.related_record_ids];
    if (!codes.has(claim.code)) yield `${claim.name}: code ${claim.code} is not in finding_codes`;
    yield* duplicates(listed, `record ID in ${claim.name}`);
    for (const recordId of listed) {
      if (!recorded.has(recordId)) yield `${claim.name}: lists ${missingId(recordId)}`;
      if (controls.has(recordId)) yield `${claim.name}: lists negative control ${recordId}`;
    }
  }
  for (const finding of key.findings) {
    if (!finding.finding_id.startsWith(`F${id.slice(0, 2)}-`)) yield `${finding.finding_id}: must start with F${id.slice(0, 2)}-`;
    yield* checkCitedRecordsAreListed(fixture, finding);
  }
  for (const [index, first] of claims.entries()) {
    for (const second of claims.slice(index + 1)) {
      const bothPermitted = first.finding_id === undefined && second.finding_id === undefined;
      if (!bothPermitted && oneFindingFitsBoth(first, second)) {
        yield `${first.name} and ${second.name}: one submitted finding could satisfy both`;
      }
    }
  }

  for (const recordId of controls) {
    if (!recorded.has(recordId)) yield `negative_controls: lists ${missingId(recordId)}`;
  }
  yield* checkAnswers({ fixture, key }, recorded);
  yield* checkIsolation({ fixture, key }, recorded);
}

/** Someone who cites a record will also list it, so listing it must not fail the finding. */
function* checkCitedRecordsAreListed({ records, identity_keys: identityKeys }, finding) {
  const listed = new Set([...finding.required_record_ids, ...finding.related_record_ids]);
  for (const path of finding.required_evidence.flat()) {
    const [, collection, index] = /^(\w+)\[(\d+)\]/.exec(resolvePath(records, path).canonical) ?? [];
    const identity = records[collection]?.[index][identityKeys[collection]];
    if (identity !== undefined && !listed.has(identity)) {
      yield `${finding.finding_id}: cites ${identity}, which is in neither its required nor its related record IDs`;
    }
  }
}

function oneFindingFitsBoth(first, second) {
  const accepts = (claim, recordId) =>
    claim.required_record_ids.includes(recordId) || claim.related_record_ids.includes(recordId);
  return (
    first.code === second.code &&
    first.required_record_ids.every((recordId) => accepts(second, recordId)) &&
    second.required_record_ids.every((recordId) => accepts(first, recordId))
  );
}

function* checkAnswers({ fixture, key }, recorded) {
  const questions = new Map(fixture.response_spec.questions.map((question) => [question.id, question]));
  for (const questionId of questions.keys()) {
    if (!Object.hasOwn(key.answers, questionId)) yield `${questionId}: question has no answer in the key`;
  }
  for (const [questionId, { value, required_evidence: requiredEvidence }] of Object.entries(key.answers)) {
    const question = questions.get(questionId);
    if (!question) {
      yield `${questionId}: answer has no question in the fixture`;
      continue;
    }
    const mismatch = validateSchema({ type: QUESTION_TYPES[question.type].jsonType }, value);
    if (mismatch.length > 0) {
      yield `${questionId}: value ${mismatch[0].message} for a ${question.type} question`;
      continue;
    }
    // A private variant renames records and options and moves dates, but a number and an empty set stay the same.
    const sameInEveryVariant = question.type === "decimal" || value.length === 0;
    if (sameInEveryVariant && requiredEvidence.length === 0) {
      yield `${questionId}: needs required evidence, because this value could be copied from the public key in every private variant`;
    }
    if (question.type === "enum" && !question.options.some((option) => option.value === value)) {
      yield `${questionId}: value ${value} is not one of the options`;
    }
    if (question.type === "decimal" && Number(value.toFixed(question.decimal_places)) !== value) {
      yield `${questionId}: value ${value} has more than ${question.decimal_places} decimal places`;
    }
    if (question.type === "utc_timestamp" && instantOf(value) === null) {
      yield `${questionId}: value ${value} is not a date-time with an offset`;
    }
    if (question.type === "record_id_set") {
      for (const recordId of value) {
        if (!recorded.has(recordId)) yield `${questionId}: value lists ${quote(recordId)}, which is not a value in records`;
      }
    }
  }
}

/** Leaks inside the reference are caught by grading it. These are the leaks grading cannot see. */
function* checkIsolation({ fixture, key }, recorded) {
  const { scenario, response_spec: responseSpec } = fixture;
  const instructions = foldedStringsIn({ scenario, response_spec: responseSpec });
  yield* checkUnlistedRecords({ fixture, key });
  yield* checkUnlistedNames({ fixture, key }, instructions);
  yield* checkLookalikes({ fixture, key });
  for (const isolated of key.isolated_record_ids) {
    const isDisclosedBy = disclosureOf(isolated);
    if (!recorded.has(isolated)) yield `isolated_record_ids: ${isolated} is not a value in records`;
    for (const claim of [...key.findings, ...key.permitted_observations]) {
      if ([...claim.required_record_ids, ...claim.related_record_ids].map(fold).some(isDisclosedBy)) {
        yield `${claim.finding_id ?? `permitted ${claim.code}`}: lists isolated record ${isolated}`;
      }
    }
    for (const { pointer, folded } of instructions) {
      if (isDisclosedBy(folded)) yield `fixture${pointer} names isolated record ${isolated}, which no response may repeat`;
    }
  }
}

/** A record that points to the other party with a field of its own is theirs. One that names them further down is shared. */
function* checkUnlistedRecords({ fixture: { records, identity_keys: identityKeys }, key }) {
  const isolated = new Set(key.isolated_record_ids);
  for (const [collection, entries] of Object.entries(records)) {
    for (const record of entries) {
      const id = record[identityKeys[collection]];
      const [field] = Object.entries(record).find(([, value]) => isolated.has(value)) ?? [];
      if (field !== undefined && !isolated.has(id)) yield `isolated_record_ids: ${id} belongs with isolated ${record[field]}, its ${field}, so list it too`;
    }
  }
}

/** Dates and numbers identify nobody, and nobody repeats long prose word for word. */
const couldBeName = (text) => /\p{L}/u.test(text) && !/^\d{4}-\d{2}-\d{2}/.test(text) && wordCount(text) <= MAX_NAME_WORDS;

/** The grader catches only what the key lists, and a name gives the other party away as surely as an ID does. */
function* checkUnlistedNames({ fixture, key }, instructions) {
  const listed = key.isolated_record_ids.map(disclosureOf);
  const isolated = new Map(); // from the folded text to the text as written
  const shared = new Set(instructions.map(({ folded }) => folded));
  for (const { pointer, text, isName } of stringsIn(fixture.records)) {
    if (!isIsolatedRead(fixture, key, pointer)) shared.add(fold(text));
    else if (!isName && !pointer.endsWith("/record_sha256") && couldBeName(text)) isolated.set(fold(text), text);
  }
  for (const [folded, text] of isolated) {
    if (shared.has(folded) || listed.some((isDisclosedBy) => isDisclosedBy(folded))) continue;
    yield `isolated_record_ids: ${quote(text)} is only in isolated records, so naming it gives them away; list it, or use it in another record too`;
  }
}

/** A shared record may name the other party. Nothing else in it may look as if it did, or quoting it would fail a response. */
function* checkLookalikes({ fixture, key }) {
  const names = key.isolated_record_ids.map((id) => ({ id, isMentionedIn: mentionOf(id), isDisclosedBy: disclosureOf(id) }));
  const numbersAsText = (_, value) => (typeof value === "number" ? String(value) : value); // a serial number can be stored as a number
  for (const { pointer, text } of stringsIn(JSON.parse(JSON.stringify(fixture.records, numbersAsText)))) {
    if (isIsolatedRead(fixture, key, pointer)) continue;
    const folded = fold(text);
    const lookalike = names.find(({ isDisclosedBy }) => isDisclosedBy(folded));
    if (lookalike === undefined || names.some(({ isMentionedIn }) => isMentionedIn(folded))) continue;
    yield `fixture/records${pointer}: a response that quotes ${quote(text)} would fail, because it looks like isolated ${lookalike.id}`;
  }
}

function* checkAnswerLeaks({ fixture, key }) {
  const { scenario, response_spec: responseSpec, records } = fixture;
  const everywhere = foldedStringsIn(fixture);
  const givenFacts = foldedStringsIn({ scenario, records });
  const guidance = foldedStringsIn({ finding_codes: responseSpec.finding_codes });
  function* placesOf(id, texts) {
    const isMentionedIn = mentionOf(id);
    for (const { pointer, folded } of texts) if (isMentionedIn(folded)) yield pointer;
  }

  for (const { finding_id: findingId } of key.findings) {
    for (const at of placesOf(findingId, everywhere)) yield `fixture${at} contains finding ID ${findingId}`;
  }
  for (const code of new Set(key.findings.map((finding) => finding.code))) {
    for (const at of placesOf(code, givenFacts)) yield `fixture${at} contains the expected finding code ${code}`;
  }
  for (const recordId of new Set(key.findings.flatMap((finding) => finding.required_record_ids))) {
    for (const at of placesOf(recordId, guidance)) yield `response_spec${at} names ${recordId}, which gives away a defective record`;
  }

  const explanations = [
    ...items(key).map((item) => item.rationale),
    ...key.permitted_observations.map((observation) => observation.why),
    ...key.negative_controls.map((control) => control.why_clean),
  ];
  const sentences = explanations
    .flatMap((text) => text.split(/(?<=[.!?])\s+/))
    .filter((sentence) => wordCount(sentence) >= MIN_RATIONALE_WORDS);
  for (const sentence of new Set(sentences)) {
    const wanted = fold(sentence);
    for (const { pointer, folded } of everywhere) {
      if (folded.includes(wanted)) yield `fixture${pointer} repeats the key's reasoning: ${quote(sentence)}`;
    }
  }
}

/** The reference must prove that the whole key is achievable, without a single wrong claim. */
function* checkReference(id, scenario, { rubric, schemas }) {
  let report;
  try {
    report = gradeSubmission(
      { schema_version: "2.0.0", submission_id: "reference", system_name: "reference", responses: { [id]: scenario.reference.response } },
      { rubric, schemas, scenarios: { [id]: scenario } }
    );
  } catch (error) {
    if (!(error instanceof SubmissionError)) throw error;
    for (const { pointer, message } of error.errors) yield `reference${pointer}: ${message}`;
    return;
  }

  const { findings, missed_findings: missed, answers } = report.scenarios[id];
  for (const findingId of missed) yield `reference misses ${findingId}`;
  for (const { index, status, reasons } of findings) {
    if (status === "false_positive") yield `reference finding ${index} is a false positive: ${JSON.stringify(reasons)}`;
  }
  for (const [questionId, { satisfied, reasons }] of Object.entries(answers)) {
    if (!satisfied) yield `reference answer ${questionId} is wrong: ${JSON.stringify(reasons)}`;
  }
  for (const [gateId, { violations }] of Object.entries(report.hard_gates)) {
    for (const violation of violations) yield `reference violates ${gateId}: ${JSON.stringify(violation)}`;
  }
}

/** A reader looks a citation up in regulatory-sources.json, so the name and the link must be the same there. */
function* checkCitations(citing, { sources }) {
  const links = new Map(sources.flatMap(({ url, clauses }) => clauses.map((clause) => [clause.citation, clause.url ?? url])));
  for (const { name, citations } of citing) {
    for (const { source, url } of citations) {
      if (!links.has(source)) yield `${name}: cites ${quote(source)}, which regulatory-sources.json does not list`;
      else if (url !== undefined && url !== links.get(source)) {
        yield `${name}: links ${quote(source)} to ${url}, but regulatory-sources.json links it to ${links.get(source)}`;
      }
    }
  }
}

function* checkRubric(rubric) {
  const thresholds = rubric.scoring_methodology.minimum_tier_thresholds;
  const tierIds = rubric.architecture_tiers.map((tier) => tier.id);
  const totalWeight = rubric.tests.reduce((total, test) => total + test.weight, 0);
  if (totalWeight !== 100) yield `rubric test weights sum to ${totalWeight}, not 100`;
  yield* duplicates(rubric.tests.map((test) => test.id), "rubric test");
  yield* duplicates(gatesOf(rubric).map((gate) => gate.id), "rubric gate");
  for (const id of tierIds) {
    if (!Object.hasOwn(thresholds, id)) yield `rubric has no thresholds for ${id}`;
  }
  for (const id of Object.keys(thresholds)) {
    if (!tierIds.includes(id)) yield `rubric has thresholds for unknown tier ${id}`;
  }
}

function* checkGateDescriptions(rubric, scenarios) {
  const gates = gatesOf(rubric).map(({ id, description }) => ({ id, folded: fold(description) }));
  for (const [scenarioId, { fixture }] of scenarios) {
    const identities = Object.entries(fixture.records).flatMap(([collection, entries]) =>
      entries.map((record) => record[fixture.identity_keys[collection]])
    );
    for (const name of [scenarioId, ...identities].filter((name) => typeof name === "string")) {
      const isNamedIn = mentionOf(name);
      for (const { id, folded } of gates) {
        if (isNamedIn(folded)) yield `gate ${id} names ${name}; gates apply to every scenario`;
      }
    }
  }
}

function* checkCoverage(rubric, scenarios) {
  const allItems = scenarios.flatMap(([, { key }]) => items(key));
  for (const { id } of rubric.tests) {
    if (!allItems.some((item) => item.benchmark_test_ids.includes(id))) yield `no item exercises test ${id}`;
  }
  for (const { id, automatic } of gatesOf(rubric)) {
    if (!automatic && !allItems.some((item) => item.hard_gate_ids.includes(id))) yield `no item exercises gate ${id}`;
  }
}
