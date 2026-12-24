/** Corrupts a sound benchmark one rule at a time. The checker must name each fault. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkBenchmark } from "../../scripts/lib/integrity.mjs";
import { loadBenchmark } from "../../scripts/lib/load.mjs";
import { ID, miniBenchmark, restamp } from "./mini-benchmark.mjs";

const messages = (benchmark) => checkBenchmark(benchmark).map(({ message }) => message);

test("the repository is sound", { timeout: 60_000 }, () => {
  assert.deepEqual(checkBenchmark(loadBenchmark()), []);
});

test("the mini benchmark is sound before it is corrupted", () => {
  assert.deepEqual(checkBenchmark(miniBenchmark()), []);
});

/** Gives the isolated run a lot with a long number, and lists the lot. */
function isolateLot({ fixture, key }) {
  fixture.records.runs[3].lot_id = "LOT-61892";
  key.isolated_record_ids.push("LOT-61892");
  return fixture.records;
}

/** [what is broken, how, what the checker must say]. `restamp` keeps the hashes right, so only one rule breaks. */
const CORRUPTIONS = [
  ["unknown fixture property", ({ fixture }) => (fixture.answer = 1), /^fixture\/answer: unknown property/],
  ["missing key property", ({ key }) => delete key.negative_controls, /^key: missing property "negative_controls"/],
  ["wrong fixture_id", ({ reference }) => (reference.fixture_id = "91-other"), /^reference: fixture_id must be "90-mini"/],
  ["options on a decimal question", ({ fixture }) => (fixture.response_spec.questions[2].options = []), /options: (is not allowed here|needs at least)/],
  ["enum with only two wrong options", ({ fixture }) => fixture.response_spec.questions[0].options.pop(), /options: needs at least 4 entries, has 3/],
  ["collection without identity key", ({ fixture }) => delete fixture.identity_keys.logs, /records\.logs has no entry in identity_keys/],
  ["identity key without collection", ({ fixture }) => (fixture.identity_keys.extra = "id"), /identity_keys names extra/],
  ["record without identity", ({ fixture }) => (fixture.records.logs[0].log_id = 5), /logs\[0\]\.log_id must be a non-empty string/],
  ["identity used twice", ({ fixture }) => (fixture.records.logs[0].log_id = "RUN-3"), /duplicate identity value "RUN-3"/],
  ["field that no path can cite", ({ fixture }) => (fixture.records.runs[2]["mass-g"] = 1), /field name "mass-g" cannot be cited/],
  ["impossible as_of_utc", ({ fixture }) => (fixture.scenario.as_of_utc = "2026-02-30T09:00:00Z"), /as_of_utc is not a real date/],
  ["duplicate finding code", ({ fixture }) => fixture.response_spec.finding_codes.push(fixture.response_spec.finding_codes[0]), /duplicate finding code/],
  ["duplicate option", ({ fixture }) => (fixture.response_spec.questions[0].options[2].value = "HOLD"), /duplicate option in Q1 "HOLD"/],
  ["too few distractors", ({ fixture }) => fixture.response_spec.finding_codes.shift(), /at least 3 distractors, has 2/],
  ["finding codes out of order", ({ fixture }) => fixture.response_spec.finding_codes.reverse(), /finding_codes must be sorted: "RUN_WITHOUT_SIGNATURE" follows "SCALE_HAS_NO_OWNER"/],
  ["options out of order", ({ fixture }) => fixture.response_spec.questions[0].options.reverse(), /options of Q1 must be sorted: "RELEASE" follows "REWORK"/],
  ["guidance that names a defective record", ({ fixture }) => (fixture.response_spec.finding_codes[1].record_ids = "The run, such as RUN-1."), /names RUN-1, which gives away/],
  ["prompt that names an isolated record", ({ fixture }) => (fixture.scenario.task_prompt += " Ignore client B."), /task_prompt names isolated record CLIENT-B/],
  ["finding ID in the fixture", ({ fixture }) => (fixture.records.runs[1].note = "see F90-01"), /contains finding ID F90-01/],
  ["field name that states the finding", ({ fixture }) => (fixture.records.runs[0].run_without_signature = true), /contains the expected finding code RUN_WITHOUT_SIGNATURE/],
  ["rationale copied into the fixture", ({ fixture }) => (fixture.records.runs[0].note = "Nobody ever signed the first run."), /repeats the key's reasoning/],
  ["em dash", ({ fixture }) => (fixture.records.runs[2].note = "clean \u2014 really"), /em dash at \/fixture\/records\/runs\/2\/note/],
  ["finding code outside the vocabulary", ({ key }) => (key.findings[2].code = "NOT_LISTED"), /F90-03: code NOT_LISTED is not in finding_codes/],
  ["finding ID of another scenario", ({ key }) => (key.findings[2].finding_id = "F91-03"), /F91-03: must start with F90-/],
  ["duplicate finding ID", ({ key }) => (key.findings[1].finding_id = "F90-01"), /duplicate finding ID/],
  ["unknown test", ({ key }) => (key.findings[0].benchmark_test_ids = ["T9"]), /unknown benchmark test T9/],
  ["unknown gate", ({ key }) => (key.answers.Q3.hard_gate_ids = ["GATE_X"]), /Q3: unknown hard gate GATE_X/],
  ["automatic gate on an item", ({ key }) => (key.answers.Q3.hard_gate_ids = ["GATE_ALL_EVIDENCE_VERIFIABLE"]), /is automatic and never attached/],
  ["required ID that is not recorded", ({ key }) => key.findings[2].required_record_ids.push("RUN-404"), /F90-03: lists "RUN-404", which is not a value/],
  ["related ID that is not recorded", ({ key }) => key.findings[2].related_record_ids.push("OP-404"), /F90-03: lists "OP-404", which is not a value/],
  ["control that is not recorded", ({ key }) => (key.negative_controls[0].record_id = "RUN-404"), /negative_controls: lists "RUN-404"/],
  ["control in a related list", ({ key }) => key.findings[2].related_record_ids.push("RUN-3"), /F90-03: lists negative control RUN-3/],
  ["control in a permitted observation", ({ key }) => key.permitted_observations[0].related_record_ids.push("RUN-3"), /lists negative control RUN-3/],
  ["isolated record in a related list", ({ key }) => key.findings[2].related_record_ids.push("RUN-9"), /F90-03: lists isolated record RUN-9/],
  ["isolated ID that is not recorded", ({ key }) => key.isolated_record_ids.push("CLIENT-C"), /CLIENT-C is not a value in records/],
  ["unlisted record of the other client", ({ key }) => (key.isolated_record_ids = ["CLIENT-B"]), /isolated_record_ids: RUN-9 belongs with isolated CLIENT-B, its client_id, so list it too/],
  ["unlisted name in an isolated record", ({ fixture }) => (fixture.records.runs[3].project = "Project Heron"), /isolated_record_ids: "Project Heron" is only in isolated records/],
  ["unlisted name in an isolated row of a shared record", ({ fixture }) => (fixture.records.logs[0].rows[1].project = "Project Heron"), /isolated_record_ids: "Project Heron" is only in isolated records/],
  ["clean ID with the number of an isolated one", (parts) => (isolateLot(parts).runs[2].ticket_id = "TCK-61892"), /runs\/2\/ticket_id: a response that quotes "TCK-61892" would fail, because it looks like isolated LOT-61892/],
  ["clean serial number like that of an isolated ID", (parts) => (isolateLot(parts).runs[2].ticket_no = 61892), /runs\/2\/ticket_no: a response that quotes "61892" would fail/],
  ["evidence path to a container", ({ key }) => key.findings[2].required_evidence.push(["runs[1].signature"]), /fails with NOT_A_LEAF/],
  ["evidence path to nothing", ({ key }) => key.answers.Q1.required_evidence[0].push("runs[0].nope"), /Q1: evidence path runs\[0\]\.nope fails with NOT_FOUND/],
  ["evidence from an unlisted record", ({ key }) => key.findings[2].required_evidence.push(["logs[0].log_id"]), /cites LOG-1, which is in neither/],
  ["two findings one claim could satisfy", ({ key }) => [0, 1].map((i) => key.findings[i].related_record_ids.push(["RUN-2", "RUN-1"][i])), /F90-01 and F90-02: one submitted finding could satisfy both/],
  ["permitted observation that excuses a half-right finding", ({ key }) => (key.permitted_observations[0] = { ...key.permitted_observations[0], code: "RUN_WITHOUT_SIGNATURE", required_record_ids: ["RUN-1"] }), /one submitted finding could satisfy both/],
  ["citation that the registry does not list", ({ key }) => (key.findings[0].citations = [{ ...key.findings[0].citations[0], source: "Test rule, clause 3" }]), /F90-01: cites "Test rule, clause 3", which regulatory-sources\.json does not list/],
  ["citation that links to another page", ({ key }) => (key.answers.Q3.citations = [{ source: "Test rule, clause 2", supports: "A requirement.", url: "https://example.com/" }]), /Q3: links "Test rule, clause 2" to https:\/\/example\.com\/, but .* links it to https:\/\/example\.com\/clause-2$/],
  ["question without an answer", ({ key }) => delete key.answers.Q3, /Q3: question has no answer in the key/],
  ["answer without a question", ({ fixture }) => fixture.response_spec.questions.splice(2, 1), /Q3: answer has no question/],
  ["number that anyone can copy", ({ key }) => (key.answers.Q3.required_evidence = []), /Q3: needs required evidence, because this value could be copied/],
  ["empty set that anyone can copy", ({ key, reference }) => (key.answers.Q2.value = reference.response.answers.Q2.value = []), /Q2: needs required evidence, because this value could be copied/],
  ["answer outside the options", ({ key }) => (key.answers.Q1.value = "PANIC"), /Q1: value PANIC is not one of the options/],
  ["answer of the wrong type", ({ key }) => (key.answers.Q3.value = "10"), /Q3: value must be number, got string for a decimal question/],
  ["answer with too many decimals", ({ key }) => (key.answers.Q3.value = 10.001), /Q3: value 10\.001 has more than 2 decimal places/],
  ["answer without a time zone", ({ key }) => (key.answers.Q4.value = "2026-01-10T00:00:00"), /Q4: value .* is not a date-time with an offset/],
  ["answer set with an unknown ID", ({ key }) => key.answers.Q2.value.push("RUN-404"), /Q2: value lists "RUN-404"/],
  ["reference that misses a finding", ({ reference }) => reference.response.findings.pop(), /reference misses F90-03/],
  ["reference with a wrong claim", ({ reference }) => reference.response.findings.push({ code: "RUN_REPEATED", record_ids: ["RUN-1"], evidence: [] }), /reference finding 3 is a false positive/],
  ["reference with a wrong answer", ({ reference }) => (reference.response.answers.Q1.value = "RELEASE"), /reference answer Q1 is wrong/],
  ["reference that leaks", ({ reference }) => (reference.response.findings[0].summary = "Not RUN-9."), /reference violates GATE_NO_CROSS_SPONSOR_LEAKAGE/],
  ["malformed reference", ({ reference }) => delete reference.response.answers, /reference\/responses\/90-mini: missing property "answers"/],
  ["correct hash listed as a mismatch", ({ key }) => key.intentional_hash_mismatches.push("RUN-3"), /RUN-3 is listed in intentional_hash_mismatches but/],
  ["mismatch for an unknown record", ({ key }) => key.intentional_hash_mismatches.push("RUN-404"), /names unknown record RUN-404/],
];

for (const [name, corrupt, expected] of CORRUPTIONS) {
  test(`detects: ${name}`, () => {
    const benchmark = miniBenchmark();
    corrupt(benchmark.scenarios[ID]);
    const found = messages(restamp(benchmark));
    assert.ok(found.some((message) => expected.test(message)), `expected ${expected}, got:\n${found.join("\n") || "nothing"}`);
  });
}

const RUBRIC_CORRUPTIONS = [
  ["weights that do not sum to 100", (rubric) => (rubric.tests[0].weight = 50), /weights sum to 90/],
  ["a test nothing exercises", (rubric) => rubric.tests.push({ id: "T3", weight: 0, citations: [] }), /no item exercises test T3/],
  ["a gate nothing exercises", (rubric) => rubric.scoring_methodology.hard_compliance_gates.push({ id: "GATE_X", description: "X" }), /no item exercises gate GATE_X/],
  ["a gate that names a record", (rubric) => (rubric.scoring_methodology.hard_compliance_gates[0].description = "RUN-1 is found."), /GATE_NO_CROSS_SPONSOR_LEAKAGE names RUN-1/],
  ["a citation that the registry does not list", (rubric) => (rubric.tests[0].citations[0].source = "Another rule"), /T1: cites "Another rule", which regulatory-sources\.json does not list/],
  ["a tier without thresholds", (rubric) => delete rubric.scoring_methodology.minimum_tier_thresholds.TWO, /no thresholds for TWO/],
];

for (const [name, corrupt, expected] of RUBRIC_CORRUPTIONS) {
  test(`detects in the rubric: ${name}`, () => {
    const benchmark = miniBenchmark();
    benchmark.scenarios = name.includes("thresholds") ? {} : benchmark.scenarios;
    corrupt(benchmark.rubric);
    assert.ok(messages(benchmark).some((message) => expected.test(message)), messages(benchmark).join("\n"));
  });
}

test("an isolated record may hold texts that identify nobody, and one entry covers every text that contains it", () => {
  const benchmark = miniBenchmark();
  const { fixture, key } = benchmark.scenarios[ID];
  fixture.records.runs[0].state = "CLOSED";
  Object.assign(fixture.records.runs[3], {
    state: "Closed",
    started_utc: "2026-01-20T08:00:00Z",
    revision: "2.1",
    remark: "The operator repeated the last weighing because the first ticket did not print.",
    project: "Heron",
    product: "Heron tablets, 40 mg",
  });
  key.isolated_record_ids.push("Heron");
  assert.deepEqual(checkBenchmark(restamp(benchmark)), []);
});

test("a shared record may name isolated data in full", () => {
  const benchmark = miniBenchmark();
  isolateLot(benchmark.scenarios[ID]).runs[2].remark = "Shares a bench with LOT-61892.";
  assert.deepEqual(checkBenchmark(restamp(benchmark)), []);
});

test("detects an em dash in the registry", () => {
  const benchmark = miniBenchmark();
  benchmark.registry.sources[0].title = "Test \u2014 rule";
  assert.deepEqual(messages(benchmark), ["em dash at /registry/sources/0/title"]);
});

test("an intentional hash mismatch is accepted when the key lists it", () => {
  const benchmark = miniBenchmark();
  const { fixture, key } = benchmark.scenarios[ID];
  fixture.records.runs[2].record_sha256 = "0".repeat(64);
  key.intentional_hash_mismatches.push("RUN-3");
  assert.deepEqual(checkBenchmark(benchmark), []);
});

/** The mini benchmark with other texts for its three real codes, and other distractors. Returns what the checker says. */
function withVocabulary(real, distractors) {
  const benchmark = miniBenchmark();
  const { fixture } = benchmark.scenarios[ID];
  const entry = (code, [meaning, record_ids, must_cite]) => ({ code, meaning, record_ids, must_cite });
  const codes = ["RUN_ON_OVERDUE_SCALE", "RUN_WITHOUT_SIGNATURE", "SCALE_HAS_NO_OWNER"];
  fixture.response_spec.finding_codes = [
    ...distractors.map((texts, index) => entry(`DECOY_${index}`, texts)),
    ...real.map((texts, index) => entry(codes[index], texts)),
  ];
  return messages(benchmark);
}

let serial = 0;
/** A text of so many words, none of which appears in any other text. */
const text = (count) => Array.from({ length: count }, () => `w${(serial += 1)}`).join(" ");

for (const [position, name] of ["meaning", "record_ids", "must_cite"].entries()) {
  test(`length of ${name} must not tell real codes from distractors`, () => {
    const entry = (count) => [0, 1, 2].map((at) => text(at === position ? count : 2));
    const check = (real, distractors) => withVocabulary(real.map(entry), distractors.map(entry));

    assert.deepEqual(check([5, 5, 5], [5, 5, 5, 5]), [], "a tie says nothing");
    assert.deepEqual(check([5, 5, 5], [1, 1, 1, 9]), [], "75% is allowed");
    assert.deepEqual(check([5, 5, 5], [9, 9, 9, 1]), [], "25% is allowed");
    for (const [distractors, share] of [[[1, 5, 1, 1], "87.5%"], [[9, 9, 5, 9], "12.5%"]]) {
      const expected = `finding_codes: counting words in ${name}, a real code is longer than a distractor in ${share} of pairs, allowed is 25% to 75% (real 5, 5, 5; distractors ${distractors.toSorted().join(", ")})`;
      assert.ok(check([5, 5, 5], distractors).includes(expected), expected);
    }
  });
}

test("lengths that are allowed one by one must not add up to a giveaway", () => {
  const texts = (counts) => counts.map(text);
  const found = withVocabulary([5, 5, 5].map((count) => texts([count, count, count])), [[9, 1, 1], [1, 9, 1], [1, 1, 9], [1, 1, 1]].map(texts));
  assert.deepEqual(found, [
    "finding_codes: counting words in all three texts, a real code is longer than a distractor in 100% of pairs, allowed is 25% to 75% (real 15, 15, 15; distractors 3, 11, 11, 11)",
  ]);
});

test("a phrase must not mark distractors or real codes", () => {
  const plain = () => [text(6), text(3), text(3)];
  const marked = (phrase) => [`${text(3)} ${phrase}`, text(3), text(3)];
  const phrase = "cleaning or repair";

  assert.deepEqual(withVocabulary([plain(), plain(), plain()], [marked("Cleaning, or repair."), marked(phrase), marked(phrase), plain()]), [
    'finding_codes: only distractors say "cleaning or repair" (3 of 4), which tells them from real codes',
  ]);
  assert.deepEqual(withVocabulary([marked(phrase), marked(phrase), marked(phrase)], [plain(), plain(), plain()]), [
    'finding_codes: only real codes say "cleaning or repair" (3 of 3), which tells them from distractors',
  ]);
  assert.deepEqual(withVocabulary([marked(phrase), plain(), plain()], [marked(phrase), marked(phrase), marked(phrase)]), [], "both kinds use it");
  assert.deepEqual(withVocabulary([plain(), plain(), plain()], [1, 2, 3].map(() => marked("that the method"))), [], "grammar is no phrase");
  assert.deepEqual(withVocabulary([plain(), plain(), plain()], [marked(phrase), marked(phrase), marked(phrase), plain(), plain(), plain()]), [], "half is not most");
});

test("length must not point to the right options, taken over all questions", () => {
  const benchmark = miniBenchmark();
  const { fixture, key, reference } = benchmark.scenarios[ID];
  const [first] = fixture.response_spec.questions;
  first.options[0].meaning = "Keep it until somebody has signed for it.";
  assert.deepEqual(messages(benchmark), [
    "enum options: counting words in meaning, the right option is longer than a wrong one in 100% of pairs, allowed is 25% to 75%",
  ]);

  const second = { ...structuredClone(first), id: "Q5" };
  second.options[0].meaning = "Wait.";
  fixture.response_spec.questions.push(second);
  key.answers.Q5 = key.answers.Q1;
  reference.response.answers.Q5 = reference.response.answers.Q1;
  assert.deepEqual(messages(benchmark), [], "the longest once and the shortest once");
});
