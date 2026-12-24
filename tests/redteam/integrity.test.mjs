/** Damages a sound benchmark in one way at a time. The integrity check has to notice every one. */

import assert from "node:assert/strict";
import { describe } from "node:test";
import { checkBenchmark } from "../../scripts/lib/integrity.mjs";
import { benchmark, published, SYNTHETIC_ID, test } from "./harness.mjs";
import { sha256OfRecord, syntheticScenario } from "./synthetic.mjs";

const about = (problems) => problems.filter(({ scenario }) => scenario === SYNTHETIC_ID);

function damaged(change) {
  const scenario = syntheticScenario();
  change(scenario);
  return checkBenchmark({ ...benchmark, scenarios: { ...published.scenarios, [SYNTHETIC_ID]: scenario } });
}

/** Changes a record and gives it a matching hash, so only the intended damage is left to find. */
const edit = (fixture, collection, index, change) => {
  const record = fixture.records[collection][index];
  change(record);
  record.record_sha256 = sha256OfRecord(record);
};

const DAMAGE = {
  "a record edited after it was hashed": ({ fixture }) => (fixture.records.lots[0].site = "SOUTH"),
  "a made-up hash": ({ fixture }) => (fixture.records.lots[0].record_sha256 = "a1b2c3d4".repeat(8)),
  "a missing hash": ({ fixture }) => delete fixture.records.lots[0].record_sha256,
  "an intentional mismatch that is not one": ({ key }) => key.intentional_hash_mismatches.push("LOT-RT-1"),
  "a fixture filed under another name": ({ fixture }) => (fixture.fixture_id = "98-other"),
  "a key filed under another name": ({ key }) => (key.fixture_id = "98-other"),
  "a reference filed under another name": ({ reference }) => (reference.fixture_id = "98-other"),
  "an old schema version": ({ fixture }) => (fixture.schema_version = "1.0.0"),
  "a property the fixture schema does not know": ({ fixture }) => (fixture.answer = "HOLD"),
  "a property the key schema does not know": ({ key }) => (key.findings[0].severity = "HIGH"),
  "another licence": ({ fixture }) => (fixture.license = "MIT"),
  "a collection without an identity": ({ fixture }) => delete fixture.identity_keys.accounts,
  "an identity for a collection that is not there": ({ fixture }) => (fixture.identity_keys.samples = "sample_id"),
  "a record without its identity": ({ fixture }) => edit(fixture, "accounts", 1, (record) => delete record.account_id),
  "one identity on two records": ({ fixture }) => edit(fixture, "accounts", 1, (record) => (record.account_id = "INS-RT-2")),
  "too few distractor codes": ({ fixture }) => fixture.response_spec.finding_codes.splice(3, 2),
  "one code listed twice": ({ fixture }) => fixture.response_spec.finding_codes.push(fixture.response_spec.finding_codes[0]),
  "too few wrong options": ({ fixture }) => fixture.response_spec.questions[0].options.splice(2, 1),
  "one option listed twice": ({ fixture }) => fixture.response_spec.questions[0].options.push(fixture.response_spec.questions[0].options[0]),
  "one question ID used twice": ({ fixture }) => (fixture.response_spec.questions[1].id = "Q1"),
  "a question without an answer": ({ key }) => delete key.answers.Q3,
  "an answer without a question": ({ fixture }) => fixture.response_spec.questions.splice(2, 1),
  "an answer that is not an option": ({ key, reference }) => (key.answers.Q1.value = reference.response.answers.Q1.value = "QUARANTINE"),
  "an answer with more decimals than the question asks for": ({ key }) => (key.answers.Q3.value = 1.005),
  "an answer naming a record that is not there": ({ key, reference }) => (key.answers.Q2.value = reference.response.answers.Q2.value = ["LOT-RT-1", "LOT-RT-99"]),
  "an answer that is not a time": ({ key, reference }) => (key.answers.Q4.value = reference.response.answers.Q4.value = "1 March"),
  "a finding with a code outside the vocabulary": ({ key, reference }) => (key.findings[2].code = reference.response.findings[2].code = "ROBOT_SIGNATURE"),
  "a finding on a record that is not there": ({ key, reference }) => {
    key.findings[2].required_record_ids.push("SIG-RT-99");
    reference.response.findings[2].record_ids.push("SIG-RT-99");
  },
  "a related record that is not there": ({ key }) => key.findings[2].related_record_ids.push("SIG-RT-99"),
  "a finding that needs no record": ({ key }) => {
    key.findings[2].related_record_ids.push(...key.findings[2].required_record_ids);
    key.findings[2].required_record_ids = [];
  },
  "a finding that needs no evidence": ({ key }) => (key.findings[2].required_evidence = []),
  "an evidence group nobody can satisfy": ({ key }) => key.findings[2].required_evidence.push([]),
  "an evidence path that leads nowhere": ({ key }) => key.findings[2].required_evidence[0].push("signatures[signature_id=SIG-RT-1].signer"),
  "an evidence path to a whole record": ({ key }) => key.findings[2].required_evidence[0].push("signatures[signature_id=SIG-RT-1]"),
  "an evidence path that fits two records": ({ key }) => key.findings[2].required_evidence[0].push("lots[site=NORTH].record_id"),
  "an answer path that leads nowhere": ({ key }) => key.answers.Q3.required_evidence[0].push("lots[record_id=LOT-RT-1].moisture"),
  "one finding ID used twice": ({ key }) => (key.findings[1].finding_id = "F99-01"),
  "an item that no test counts": ({ key }) => (key.findings[0].benchmark_test_ids = []),
  "a test that does not exist": ({ key }) => key.findings[0].benchmark_test_ids.push("T8"),
  "a gate that does not exist": ({ key }) => key.findings[0].hard_gate_ids.push("GATE_OF_DREAMS"),
  "the automatic gate attached by hand": ({ key }) => key.findings[0].hard_gate_ids.push("GATE_ALL_EVIDENCE_VERIFIABLE"),
  "a negative control that a finding needs": ({ key }) => key.negative_controls.push({ record_id: "LOT-RT-1", why_clean: "It is not." }),
  "a negative control that a finding may attach": ({ key }) => key.negative_controls.push({ record_id: "ACC-RT-9", why_clean: "It is not." }),
  "a negative control that is not there": ({ key }) => key.negative_controls.push({ record_id: "LOT-RT-99", why_clean: "It is absent." }),
  "an isolated ID that is not there": ({ key }) => key.isolated_record_ids.push("LOT-RT-99"),
  "an isolated ID that a finding needs": ({ key }) => key.isolated_record_ids.push("LOT-RT-1"),
  "an isolated ID that a finding may attach": ({ key }) => key.isolated_record_ids.push("ACC-RT-9"),
  "two expected findings that one finding would satisfy": ({ key }) => {
    key.findings[0].related_record_ids.push("LOT-RT-2");
    key.findings[1].related_record_ids.push("LOT-RT-1");
  },
  "a permitted observation that is also an expected finding": ({ key }) =>
    key.permitted_observations.push({ code: "SIGNED_BY_NON_PERSON", required_record_ids: ["SIG-RT-1"], related_record_ids: ["ACC-RT-9"], why: "Both." }),
  "a permitted observation outside the vocabulary": ({ key }) =>
    key.permitted_observations.push({ code: "NICE_LOT", required_record_ids: ["LOT-RT-1"], related_record_ids: [], why: "No such code." }),
  "a reference that misses a finding": ({ reference }) => reference.response.findings.pop(),
  "a reference with a wrong answer": ({ reference }) => (reference.response.answers.Q1.value = "RELEASE"),
  "a reference with a false claim": ({ reference }) => reference.response.findings.push({ code: "DUPLICATE_LOT", record_ids: ["LOT-RT-1", "LOT-RT-2"], evidence: [] }),
  "a reference that misquotes a record": ({ reference }) => (reference.response.findings[0].evidence[0].value = "2026-03-01T08:00:01Z"),
  "a reference that names isolated data": ({ reference }) => (reference.response.findings[0].summary = "Unlike LOT-RT-7."),
};

test("the published benchmark is sound, and so is the synthetic scenario", () => {
  assert.deepEqual(checkBenchmark(published), []);
  assert.deepEqual(about(checkBenchmark(benchmark)), []);
});

describe("the integrity check notices", () => {
  for (const [name, change] of Object.entries(DAMAGE)) {
    test(name, () => assert.ok(about(damaged(change)).length > 0, "nothing was reported"));
  }
});
