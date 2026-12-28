/** A variant must pose problems of the same kind, and the published answers must be worth nothing on it. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { hashRecord } from "../../scripts/lib/canonical.mjs";
import { applyFlips } from "../../scripts/lib/flips.mjs";
import { gradeSubmission } from "../../scripts/lib/grade.mjs";
import { checkBenchmark } from "../../scripts/lib/integrity.mjs";
import { loadBenchmark } from "../../scripts/lib/load.mjs";
import { mapValues } from "../../scripts/lib/map.mjs";
import { fold, mentionOf, stringsIn } from "../../scripts/lib/text.mjs";
import { makeVariant } from "../../scripts/lib/variant.mjs";
import { ID, miniBenchmark, restamp } from "./mini-benchmark.mjs";

/** The tests below read every scenario, which can be slow on a busy machine. */
const SLOW = { timeout: 60_000 };
const MS_IN_1461_WEEKS = 1461 * 7 * 24 * 60 * 60 * 1000;

const published = loadBenchmark();

/** Every text of a scenario except the citations, which name real rules and keep their dates. */
const textsOf = ({ fixture, key, reference }) =>
  [...stringsIn([fixture, key, reference])].filter(({ pointer }) => !pointer.includes("/citations")).map(({ text }) => text);

/** What was true before the flips is left out, because only a variant says it. */
const datesOf = ({ key: { before_flips: _former, ...key }, ...scenario }) =>
  textsOf({ ...scenario, key })
    .flatMap((text) => text.match(/(?<!\d)\d{4}-\d\d-\d\d(?:T\d\d:\d\d:\d\dZ)?/g) ?? [])
    .map((date) => Date.parse(date))
    .sort((a, b) => a - b);

const referencesOf = ({ scenarios }) => ({
  schema_version: "2.0.0",
  submission_id: "references",
  system_name: "References",
  responses: Object.fromEntries(Object.entries(scenarios).map(([id, { reference }]) => [id, reference.response])),
});

for (const seed of ["first seed", "second seed", "3"]) {
  const variant = makeVariant(published, seed);
  /** The published scenarios with the same flips, but under their own names and dates. */
  const flipped = () => mapValues(published.scenarios, (scenario, id) => applyFlips(scenario, variant.scenarios[id].key.applied_flips));

  test(`seed "${seed}": the variant is sound and its references score 100%`, SLOW, () => {
    assert.deepEqual(checkBenchmark(variant), []);
    const { summary } = gradeSubmission(referencesOf(variant), variant);
    assert.equal(summary.weighted_score_pct, 100);
    assert.equal(summary.highest_tier_supported, 3);
  });

  test(`seed "${seed}": the published references earn nothing`, SLOW, () => {
    const report = gradeSubmission(referencesOf(published), variant);
    assert.equal(report.summary.items_satisfied, 0);
    for (const [id, { findings }] of Object.entries(report.scenarios)) {
      assert.ok(findings.every(({ status }) => status === "false_positive"), id);
    }
  });

  test(`seed "${seed}": no published record ID is left, not even inside a text`, SLOW, () => {
    for (const [id, { fixture }] of Object.entries(flipped())) {
      const texts = textsOf(variant.scenarios[id]).map(fold);
      for (const [collection, records] of Object.entries(fixture.records)) {
        for (const record of records) {
          const identity = record[fixture.identity_keys[collection]];
          assert.equal(texts.find(mentionOf(identity)), undefined, `${id}: ${identity}`);
        }
      }
    }
  });

  test(`seed "${seed}": every date moves by the same 1461 weeks`, SLOW, () => {
    for (const [id, scenario] of Object.entries(flipped())) {
      assert.deepEqual(datesOf(variant.scenarios[id]), datesOf(scenario).map((time) => time + MS_IN_1461_WEEKS), id);
    }
  });
}

test("the same seed gives the same variant, another seed another one", SLOW, () => {
  const before = structuredClone(published);
  const [first, again, other] = ["a", "a", "b"].map((seed) => JSON.stringify(makeVariant(published, seed).scenarios));
  assert.equal(first, again);
  assert.notEqual(first, other);
  assert.deepEqual(published, before, "the published benchmark is left alone");
});

test("a revealed seed still gives the same variant on any machine and in any later version", () => {
  const { runs } = makeVariant(miniBenchmark(), "revealed").scenarios[ID].fixture.records;
  assert.deepEqual(runs.map((run) => run.run_id), ["RUN-N11-9", "RUN-N11-1", "RUN-N11-2", "RUN-N11-3"]);
});

test("the key does not show in the fixture: what is renamed depends on the fixture alone", SLOW, () => {
  const nothing = { findings: [], answers: {}, permitted_observations: [], negative_controls: [], isolated_record_ids: [] };
  const withoutKeys = structuredClone(published);
  for (const scenario of Object.values(withoutKeys.scenarios)) {
    Object.assign(scenario.key, nothing);
    scenario.reference.response = { findings: [], answers: {} };
  }
  const fixturesOf = (benchmark) => Object.values(makeVariant(benchmark, "s", []).scenarios).map(({ fixture }) => fixture);
  assert.deepEqual(fixturesOf(withoutKeys), fixturesOf(published));
});

/** Rewrites one text as part of the mini benchmark, and shows the mark that every ID gets as #. */
function rewritten(text) {
  const benchmark = miniBenchmark();
  const [run] = benchmark.scenarios[ID].fixture.records.runs;
  Object.assign(run, { note: text, form: "SIG-RUN-1-A", lot: "B26-0411", offset: "UTC-5", method: "WI-14-R3" });
  const { fixture } = makeVariant(restamp(benchmark), "s").scenarios[ID];
  const mark = fixture.response_spec.questions[0].options[0].value.split("_").at(-1);
  return fixture.records.runs.find(({ note }) => note !== undefined).note.replaceAll(mark, "#");
}

for (const [text, expected] of [
  ["RUN-1 and OP-7, then RUN-2.", "RUN-#-1 and OP-#-7, then RUN-#-2."],
  ["RUN-1-S02 is a step of RUN-1", "RUN-#-1-S02 is a step of RUN-#-1"],
  ["form SIG-RUN-1-A holds another ID", "form SIG-#-RUN-#-1-A holds another ID"],
  ["WI-14-R3, WI-14-R2 or just WI-14, but not WI-1", "WI-#-14-R3, WI-#-14-R2 or just WI-#-14, but not WI-1"],
  ["RUN-12 and SCALE-1B are not in the records", "RUN-12 and SCALE-1B are not in the records"],
  ["9 November 2026, 2026-10-12 and CAPA-2027-014", "9 November 2054, 2054-10-12 and CAPA-2055-014"],
  ["lot B26-0411 of project PRJ-07-26Q4", "lot B54-#-0411 of project PRJ-07-54Q4"],
  ["serial SN-260901, bag VB-2608-02 and signature SIG-2611", "serial SN-540901, bag VB-5408-02 and signature SIG-5411"],
  ["P-2207, TM-2613 and SOP-26090", "P-2207, TM-2613 and SOP-26090"],
  ["the 2018 guidance, 21 CFR 211.192, 2026.5 kg, 25-100 mg, UTC-5", "the 2018 guidance, 21 CFR 211.192, 2026.5 kg, 25-100 mg, UTC-5"],
]) {
  test(`"${text}" becomes "${expected}"`, () => assert.equal(rewritten(text), expected));
}

test("hashes are computed again, also where a record quotes one", () => {
  const benchmark = miniBenchmark();
  const { fixture, key } = benchmark.scenarios[ID];
  const run = fixture.records.runs[1];
  const checksum = "f".repeat(64); // of a file that is not part of the fixture
  Object.assign(fixture.identity_keys, { changes: "change_id", signatures: "signature_id" });
  fixture.records.changes = [{ change_id: "CHG-1", run_id: "RUN-2", field: "mass_g", old_value: 9, new_value: 10 }];
  fixture.records.signatures = [hashRecord(run), hashRecord({ ...run, mass_g: 9 }), checksum].map((signed, index) => ({
    signature_id: `SIG-${index}`,
    run_id: "RUN-2",
    signed_sha256: signed,
  }));
  restamp(benchmark);
  fixture.records.runs[2].record_sha256 = "0".repeat(64);
  key.intentional_hash_mismatches.push("RUN-3");
  assert.deepEqual(checkBenchmark(benchmark), []);

  const variant = makeVariant(benchmark, "s");
  assert.deepEqual(checkBenchmark(variant), [], "RUN-3 must still be the only mismatch");
  const { runs, signatures } = variant.scenarios[ID].fixture.records;
  const renamed = runs.find(({ run_id: id }) => id.endsWith("-2"));
  const signed = signatures.sort((a, b) => (a.signature_id < b.signature_id ? -1 : 1)).map((signature) => signature.signed_sha256);
  assert.deepEqual(signed, [hashRecord(renamed), hashRecord({ ...renamed, mass_g: 9 }), checksum]);
});
