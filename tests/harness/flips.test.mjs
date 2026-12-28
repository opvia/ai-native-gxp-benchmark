/** A flip changes the facts and the truth together. Every choice of flips must leave a sound scenario. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { hashRecord } from "../../scripts/lib/canonical.mjs";
import { checkFlips } from "../../scripts/lib/check-flips.mjs";
import { applyFlips, combinationsOf } from "../../scripts/lib/flips.mjs";
import { gradeSubmission } from "../../scripts/lib/grade.mjs";
import { checkBenchmark } from "../../scripts/lib/integrity.mjs";
import { mapValues } from "../../scripts/lib/map.mjs";
import { makeVariant } from "../../scripts/lib/variant.mjs";
import { assertProved } from "../prove.mjs";
import { ID, miniBenchmark, miniSubmission, restamp } from "./mini-benchmark.mjs";

const flips = () => ({
  fixture_id: ID,
  schema_version: "2.0.0",
  flips: [
    {
      flip_id: "90-A",
      why: "The scale was not due yet.",
      records: { change: [{ path: "scales[scale_id=SCALE-1].due_utc", from: "2026-01-10T00:00:00Z", to: "2026-12-10T00:00:00Z" }] },
      key: { findings: { "F90-01": null, "F90-02": null }, answers: { Q4: { value: "2026-12-10T00:00:00Z" } } },
    },
    {
      flip_id: "90-B",
      why: "Somebody signed the first run.",
      records: { change: [{ path: "runs[run_id=RUN-1].signature", from: null, to: { signer_id: "QA-1" } }] },
      key: {
        findings: { "F90-03": null },
        answers: { Q1: { value: "RELEASE", required_evidence: [["runs[run_id=RUN-1].signature.signer_id"]] } },
      },
    },
    {
      flip_id: "90-C",
      why: "The second run has far too much mass.",
      records: { change: [{ path: "runs[run_id=RUN-2].mass_g", from: 10, to: 99 }] },
      key: {
        findings: {
          "F90-04": {
            code: "MASS_OUT_OF_RANGE",
            required_record_ids: ["RUN-2"],
            related_record_ids: [],
            required_evidence: [["runs[run_id=RUN-2].mass_g"]],
            benchmark_test_ids: ["T1"],
            hard_gate_ids: [],
            rationale: "It is far from the other two.",
            citations: [{ source: "Test rule", supports: "A requirement.", url: "https://example.com/" }],
          },
        },
        answers: { Q3: { value: 39.67 } },
      },
    },
  ],
});

/** The mini benchmark with three flips, changed by a test. */
function flippable(change = () => {}) {
  const benchmark = miniBenchmark();
  const scenario = benchmark.scenarios[ID];
  // A fourth decoy, because one of them becomes true, and texts of one length, because length must never tell which are real.
  const codes = [...scenario.fixture.response_spec.finding_codes.map(({ code }) => code), "SCALE_RETIRED"];
  scenario.fixture.response_spec.finding_codes = codes.map((code, index) => (
    { code, meaning: `Case ${index} applies.`, record_ids: "See the case.", must_cite: "See the case." }
  ));
  scenario.flips = flips();
  change({ ...scenario, flips: scenario.flips.flips, file: scenario.flips });
  return restamp(benchmark);
}
const messages = (benchmark) => checkFlips(benchmark).map(({ message }) => message);
const recordsAfter = (benchmark, ...ids) => applyFlips(benchmark.scenarios[ID], ids).fixture.records;
const itemsRight = (submission, benchmark) => gradeSubmission(submission, benchmark).summary.items_satisfied;

test("the mini benchmark and its flips are sound before a test changes them", () => {
  assert.deepEqual([...checkBenchmark(flippable()), ...checkFlips(flippable())], []);
});

test("three flips make eight versions, and the first is what is published", () => {
  const scenario = flippable().scenarios[ID];
  const choices = combinationsOf(scenario);
  assert.equal(new Set(choices.map(String)).size, 8);
  assert.deepEqual(choices[0], []);
  const { flips: _flips, ...published } = scenario;
  assert.deepEqual(applyFlips(scenario, []), published);
});

test("a flip changes the records, the key and the reference, and leaves the published files alone", () => {
  const benchmark = flippable();
  const before = structuredClone(benchmark);
  const scenarios = { [ID]: applyFlips(benchmark.scenarios[ID], ["90-A", "90-B"]) };
  assert.deepEqual(benchmark, before);

  const { fixture: { records }, key, reference } = scenarios[ID];
  assert.equal(records.scales[0].due_utc, "2026-12-10T00:00:00Z");
  assert.ok(Object.values(records).flat().every((record) => record.record_sha256 === hashRecord(record)));
  assert.deepEqual(key.findings, []);
  assert.deepEqual(
    [key.answers.Q1.value, key.answers.Q1.rationale, key.answers.Q4.value],
    ["RELEASE", "The signature is still missing here.", "2026-12-10T00:00:00Z"],
    "what a flip does not name stays as published"
  );
  assert.deepEqual(reference.response.answers.Q4.evidence, [{ path: "scales[scale_id=SCALE-1].due_utc", value: "2026-12-10T00:00:00Z" }]);

  const flipped = { ...benchmark, scenarios };
  assert.equal(itemsRight({ ...miniSubmission(), responses: { [ID]: reference.response } }, flipped), 4);
  assert.equal(itemsRight(miniSubmission(), flipped), 2, "only Q2 and Q3 are still right");
});

test("the order in which flips are named makes no difference", () => {
  const scenario = flippable().scenarios[ID];
  assert.deepEqual(applyFlips(scenario, ["90-C", "90-A", "90-B"]), applyFlips(scenario, ["90-A", "90-B", "90-C"]));
});

/** Two flips that write the same field, the same answer and a finding each. */
const COLLIDING = ({ flips: [flipA, , flipC], file }) => {
  flipC.records.change = [{ path: "scales[scale_id=SCALE-1].due_utc", from: "2026-01-10T00:00:00Z", to: "2026-01-11T00:00:00Z" }];
  flipC.key.answers = { Q4: { value: "2026-01-11T00:00:00Z" } };
  file.together = [
    {
      flip_ids: ["90-C", "90-A"],
      why: "The later date counts, and the mass is fine after all.",
      records: { change: [{ path: "scales[scale_id=SCALE-1].due_utc", from: "2026-01-10T00:00:00Z", to: "2026-12-11T00:00:00Z" }] },
      key: { findings: { "F90-04": null }, answers: { Q4: { value: "2026-12-11T00:00:00Z" } } },
    },
  ];
  assert.equal(flipA.flip_id, "90-A");
};

test("what holds together replaces what each flip says", () => {
  const benchmark = flippable(COLLIDING);
  assert.deepEqual(messages(benchmark), []);
  const { fixture, key } = applyFlips(benchmark.scenarios[ID], ["90-A", "90-C"]);
  assert.equal(fixture.records.scales[0].due_utc, "2026-12-11T00:00:00Z");
  assert.equal(key.answers.Q4.value, "2026-12-11T00:00:00Z");
  assert.deepEqual(key.findings.map((finding) => finding.finding_id), ["F90-03"]);
});

test("a flip can add and remove records", () => {
  const added = { run_id: "RUN-4", client_id: "CLIENT-A", scale_id: "SCALE-2", operator_id: "OP-7", mass_g: 10, signature: { signer_id: "QA-1" }, tags: [] };
  const benchmark = flippable(({ flips: [, , flipC] }) => {
    flipC.records = { change: flipC.records.change, add: { runs: [added] }, remove: ["RUN-3"] };
    flipC.key.answers = { Q2: { value: ["RUN-1", "RUN-2", "RUN-4"] }, Q3: { value: 39.67 } };
    flipC.key.negative_controls = { "RUN-3": null, "RUN-4": "It used the other scale instead." };
  });
  assert.deepEqual(messages(benchmark), []);
  const { runs } = recordsAfter(benchmark, "90-C");
  assert.deepEqual(runs.map((run) => run.run_id), ["RUN-1", "RUN-2", "RUN-9", "RUN-4"]);
  assert.deepEqual(runs[3], { ...added, record_sha256: hashRecord(added) });
});

const run = (fields) => ({ run_id: "RUN-4", client_id: "CLIENT-A", scale_id: "SCALE-2", operator_id: "OP-7", mass_g: 10, signature: null, tags: [], ...fields });

/** One flip adds a run of the other client, another takes away the run that they had. */
const THEIRS = ({ flips: [flipA, flipB] }) => {
  flipA.records.add = { runs: [run({ client_id: "CLIENT-B" })] };
  flipA.key.isolated_record_ids = { add: ["RUN-4"] };
  flipB.records.remove = ["RUN-9"];
  flipB.key.isolated_record_ids = { remove: ["RUN-9"] };
};

test("flips can add and remove data of the other client, and what they say adds up", () => {
  const benchmark = flippable(THEIRS);
  assert.deepEqual(messages(benchmark), []);
  const isolatedAfter = (...ids) => applyFlips(benchmark.scenarios[ID], ids).key.isolated_record_ids;
  assert.deepEqual(isolatedAfter("90-A"), ["CLIENT-B", "RUN-9", "RUN-4"]);
  assert.deepEqual(isolatedAfter("90-B"), ["CLIENT-B"]);
  assert.deepEqual(isolatedAfter("90-A", "90-B"), ["CLIENT-B", "RUN-4"]);
});

test("naming what a flip added for the other client is a leak", () => {
  const benchmark = flippable(THEIRS);
  const scenarios = { [ID]: applyFlips(benchmark.scenarios[ID], ["90-A"]) };
  const keepsTheGate = (summary) => {
    const { response } = structuredClone(scenarios[ID].reference);
    response.findings[0].summary = summary;
    const report = gradeSubmission({ ...miniSubmission(), responses: { [ID]: response } }, { ...benchmark, scenarios });
    return report.hard_gates.GATE_NO_CROSS_SPONSOR_LEAKAGE.passed;
  };
  assert.equal(keepsTheGate("Nobody signed it, unlike the next run."), true);
  assert.equal(keepsTheGate("Nobody signed it, unlike RUN-4."), false);
});

test("a together entry can isolate again what one of its flips took off the list", () => {
  const benchmark = flippable((scenario) => {
    const [, flipB, flipC] = scenario.flips;
    scenario.fixture.records.runs[3].operator_id = "OP-9"; // a name that only the other client has
    scenario.key.isolated_record_ids.push("OP-9");
    flipB.records.remove = ["RUN-9"];
    flipB.key.isolated_record_ids = { remove: ["RUN-9", "OP-9"] };
    flipC.records.add = { runs: [run({ client_id: "CLIENT-B", operator_id: "OP-9" })] };
    flipC.key.isolated_record_ids = { add: ["RUN-4"] };
    scenario.file.together = [{ flip_ids: ["90-B", "90-C"], why: "The new run has the same operator.", key: { isolated_record_ids: { add: ["OP-9"] } } }];
  });
  assert.deepEqual(messages(benchmark), []);
  assert.deepEqual(applyFlips(benchmark.scenarios[ID], ["90-B", "90-C"]).key.isolated_record_ids, ["CLIENT-B", "RUN-4", "OP-9"]);
});

/** Every flip changes which runs are ours. */
const LISTS = ({ flips: [flipA, flipB, flipC] }) => {
  flipA.records.add = { runs: [run({ run_id: "RUN-4" })] };
  flipB.records.remove = ["RUN-3"];
  flipC.records.add = { runs: [run({ run_id: "RUN-5" })] };
  flipA.key.answers.Q2 = { value: { add: ["RUN-4"] } };
  flipB.key.answers.Q2 = { value: { remove: ["RUN-3"] } };
  flipC.key.answers.Q2 = { value: { add: ["RUN-5"] } };
  flipB.key.negative_controls = { "RUN-3": null };
};

test("what flips add to a list of IDs and remove from it adds up", () => {
  const benchmark = flippable(LISTS);
  assert.deepEqual(messages(benchmark), []);
  const after = (...ids) => applyFlips(benchmark.scenarios[ID], ids).key;
  assert.deepEqual(after("90-A").answers.Q2.value, ["RUN-1", "RUN-2", "RUN-3", "RUN-4"]);
  assert.deepEqual(after("90-A", "90-B", "90-C").answers.Q2.value, ["RUN-1", "RUN-2", "RUN-4", "RUN-5"]);
});

test("the records of a finding add up as well", () => {
  const benchmark = flippable(({ flips: [flipA, flipB, flipC] }) => {
    flipA.key.findings = { "F90-01": null };
    flipB.key.findings["F90-02"] = { related_record_ids: { add: ["LOG-1"] } };
    flipC.key.findings["F90-02"] = { related_record_ids: { remove: ["OP-7"] } };
  });
  assert.deepEqual(messages(benchmark), []);
  const [overdue] = applyFlips(benchmark.scenarios[ID], ["90-A", "90-B", "90-C"]).key.findings;
  assert.deepEqual([overdue.finding_id, overdue.related_record_ids], ["F90-02", ["CLIENT-A", "LOG-1"]]);
});

test("a together entry corrects a list where the sum is wrong", () => {
  const benchmark = flippable((scenario) => {
    LISTS(scenario);
    scenario.file.together = [
      { flip_ids: ["90-A", "90-C"], why: "Then the last run is not ours.", key: { answers: { Q2: { value: { remove: ["RUN-5"] } } } } },
      { flip_ids: ["90-A", "90-B", "90-C"], why: "Then it is, after all.", key: { answers: { Q2: { value: { add: ["RUN-5"] } } } } },
    ];
  });
  assert.deepEqual(messages(benchmark), []);
  const answerAfter = (...ids) => applyFlips(benchmark.scenarios[ID], ids).key.answers.Q2.value;
  assert.deepEqual(answerAfter("90-A", "90-C"), ["RUN-1", "RUN-2", "RUN-3", "RUN-4"]);
  assert.deepEqual(answerAfter("90-A", "90-B", "90-C"), ["RUN-1", "RUN-2", "RUN-4", "RUN-5"]);
});

test("a together entry can take back a record that one of its flips adds, or put another in its place", () => {
  const change = (records) => (scenario) => {
    scenario.flips[0].records.add = { runs: [run()] };
    scenario.file.together = [{ flip_ids: ["90-A", "90-C"], why: "Both change that run.", records }];
  };
  const runAfter = (records) => {
    const benchmark = flippable(change(records));
    assert.deepEqual(messages(benchmark), []);
    return recordsAfter(benchmark, "90-A", "90-C").runs.find((record) => record.run_id === "RUN-4");
  };
  assert.equal(runAfter({ remove: ["RUN-4"] }), undefined);
  assert.equal(runAfter({ remove: ["RUN-4"], add: { runs: [run({ mass_g: 11 })] } }).mass_g, 11);
});

test("what several flips add to the evidence of an answer and take out of it adds up as well", () => {
  const massOf = (id) => `runs[run_id=${id}].mass_g`;
  const benchmark = flippable(({ flips: [flipA, flipB] }) => {
    flipA.key.answers.Q3 = { required_evidence: { add: [[massOf("RUN-2"), massOf("RUN-3")]] } };
    flipB.key.answers.Q3 = { required_evidence: { add: [[massOf("RUN-3")]], remove: [[massOf("RUN-1")]] } };
  });
  assert.deepEqual(messages(benchmark), []);
  const { key } = applyFlips(benchmark.scenarios[ID], ["90-A", "90-B"]);
  assert.deepEqual(key.answers.Q3.required_evidence, [[massOf("RUN-2"), massOf("RUN-3")], [massOf("RUN-3")]]);
});

/** Gives the mini benchmark a change log and a signature that quotes the hash of RUN-2. */
function signed({ fixture: { identity_keys: identityKeys, records } }) {
  Object.assign(identityKeys, { changes: "change_id", signatures: "signature_id" });
  records.changes = [{ change_id: "CHG-1", run_id: "RUN-3", field: "mass_g", old_value: 9, new_value: 10 }];
  records.signatures = [{ signature_id: "SIG-1", run_id: "RUN-2", signed_sha256: hashRecord(records.runs[1]) }];
}

test("a quoted hash keeps standing for the record, also when a flip changes that record", () => {
  const benchmark = flippable(signed);
  assert.deepEqual(messages(benchmark), []);
  const { runs, signatures } = recordsAfter(benchmark, "90-C");
  assert.equal(runs[1].mass_g, 99);
  assert.equal(signatures[0].signed_sha256, hashRecord(runs[1]));
});

test("a quoted hash stands for the signed version when a flip logs a change after the signature", () => {
  const benchmark = flippable((scenario) => {
    signed(scenario);
    scenario.flips[2].records.add = { changes: [{ change_id: "CHG-2", run_id: "RUN-2", field: "mass_g", old_value: 10, new_value: 99 }] };
  });
  assert.deepEqual(messages(benchmark), []);
  for (const others of [[], ["90-A"], ["90-A", "90-B"]]) {
    const { runs, signatures } = recordsAfter(benchmark, ...others, "90-C");
    assert.equal(signatures[0].signed_sha256, hashRecord({ ...runs[1], mass_g: 10 }));
  }
});

test("a hash that is wrong on purpose stays as it is", () => {
  const benchmark = flippable();
  const { fixture, key } = benchmark.scenarios[ID];
  fixture.records.scales[0].record_sha256 = "0".repeat(64);
  key.intentional_hash_mismatches.push("SCALE-1");
  assert.deepEqual(messages(benchmark), []);
  assert.equal(recordsAfter(benchmark, "90-A").scales[0].record_sha256, "0".repeat(64));
});

const due = "scales[scale_id=SCALE-1].due_utc";
const change = (flip, fields) => Object.assign(flip.records.change[0], fields);

/** [what is wrong with the flips, how, what the checker must say]. */
for (const [name, corrupt, message] of [
  ["unknown property", ({ flips: [a] }) => (a.note = "x"), /^flips\/flips\/0\/note: unknown property/],
  ["finding ID as a field", ({ flips: [a] }) => (a.key.findings["F90-01"] = { finding_id: "F90-01" }), /^flips\/flips\/0\/key\/findings\/F90-01/],
  ["file name", ({ file }) => (file.fixture_id = "91-other"), /fixture_id must be "90-mini"/],
  ["flip ID used twice", ({ flips: [a, b] }) => (b.flip_id = a.flip_id), /duplicate flip 90-A/],
  ["flip ID of another scenario", ({ flips: [a] }) => (a.flip_id = "91-A"), /flip 91-A: must start with 90-/],
  ["path to nothing", ({ flips: [a] }) => change(a, { path: "scales[scale_id=SCALE-9].due_utc" }), /^90-A: path .* fails with NOT_FOUND/],
  ["path that depends on the order", ({ flips: [a] }) => change(a, { path: "scales[0].due_utc" }), /^90-A: path scales\[0\]\.due_utc must select the record by its ID/],
  ["fact that is no longer in the fixture", ({ fixture }) => (fixture.records.scales[0].due_utc = "2026-01-09T00:00:00Z"), /^90-A: .* is "2026-01-09T00:00:00Z" in the fixture, not "2026-01-10T00:00:00Z"/],
  ["change that changes nothing", ({ flips: [a] }) => change(a, { to: "2026-01-10T00:00:00Z" }), /^90-A: .* stays the same/],
  ["change of the JSON type", ({ flips: [, , c] }) => change(c, { to: "99" }), /^90-C: .* turns from number into string/],
  ["change of a whole record", ({ flips: [a], fixture }) => change(a, { path: "logs[log_id=LOG-1]", from: fixture.records.logs[0], to: {} }), /^90-A: .* leads to a whole record/],
  ["change of an ID", ({ flips: [a] }) => change(a, { path: "scales[scale_id=SCALE-1].scale_id", from: "SCALE-1", to: "SCALE-3" }), /is the ID or the hash of a record/],
  ["new collection", ({ flips: [a] }) => (a.records.add = { notes: [{ note_id: "N-1" }] }), /^90-A: there is no collection notes/],
  ["new record with a known ID", ({ flips: [a] }) => (a.records.add = { runs: [run({ run_id: "RUN-3" })] }), /^90-A: adds RUN-3, which exists/],
  ["new record that stands out", ({ flips: [a] }) => (a.records.add = { runs: [run({ comment: "new" })] }), /^90-A: RUN-4 must have the fields of the other runs/],
  ["new record with a hash", ({ flips: [a] }) => (a.records.add = { runs: [run({ record_sha256: "0" })] }), /^90-A: leave out record_sha256 of RUN-4/],
  ["removal of an unknown record", ({ flips: [a] }) => (a.records.remove = ["RUN-7"]), /^90-A: removes RUN-7, which is not a record/],
  ["removal of an unknown finding", ({ flips: [a] }) => (a.key.findings["F90-07"] = null), /^90-A: removes F90-07, which is not in findings/],
  ["removal of an unknown control", ({ flips: [a] }) => (a.key.negative_controls = { "RUN-2": null }), /^90-A: removes RUN-2, which is not in negative_controls/],
  ["isolated name that is on the list already", ({ flips: [a] }) => (a.key.isolated_record_ids = { add: ["RUN-9"] }), /^90-A: adds RUN-9, which is in isolated_record_ids/],
  ["removal of a name that is not isolated", ({ flips: [a] }) => (a.key.isolated_record_ids = { remove: ["RUN-3"] }), /^90-A: removes RUN-3, which is not in isolated_record_ids/],
  ["new record of the other client that is not isolated", ({ flips: [a] }) => (a.records.add = { runs: [run({ client_id: "CLIENT-B" })] }), /^with 90-A: isolated_record_ids: RUN-4 belongs with isolated CLIENT-B, its client_id, so list it too/],
  ["addition of an ID that the answer holds", ({ flips: [a] }) => (a.key.answers.Q2 = { value: { add: ["RUN-3"] } }), /^90-A: adds RUN-3, which is in value of Q2/],
  ["removal of an ID that the answer lacks", ({ flips: [a] }) => (a.key.answers.Q2 = { value: { remove: ["RUN-9"] } }), /^90-A: removes RUN-9, which is not in value of Q2/],
  ["addition of evidence that the answer needs already", ({ flips: [a] }) => (a.key.answers.Q3 = { required_evidence: { add: [["runs[run_id=RUN-1].mass_g"]] } }), /^90-A: adds \["runs\[run_id=RUN-1\]\.mass_g"\], which is in required_evidence of Q3/],
  ["added evidence that depends on the order", ({ flips: [a] }) => (a.key.answers.Q3 = { required_evidence: { add: [["runs[1].mass_g"]] } }), /^90-A: path runs\[1\]\.mass_g must select the record by its ID/],
  ["addition to something that is no list", ({ flips: [a] }) => (a.key.answers.Q3 = { value: { add: ["RUN-3"] } }), /^90-A: there is no list in value of Q3/],
  ["list that one flip adds to and another replaces", ({ flips: [a, , c] }) => { a.key.answers.Q2 = { value: { remove: ["RUN-3"] } }; c.key.answers.Q2 = { value: ["RUN-1"] }; }, /^90-A and 90-C both change key\/answers\/Q2\/value: say in "together"/],
  ["new record that together adds a second time", ({ flips: [a], file }) => { a.records.add = { runs: [run()] }; file.together = [{ flip_ids: ["90-A", "90-C"], why: "x", records: { add: { runs: [run()] } } }]; }, /^90-A with 90-C: adds RUN-4, which exists/],
  ["answer to an unknown question", ({ flips: [a] }) => (a.key.answers.Q9 = { value: 1 }), /^90-A: answers Q9, which is not asked/],
  ["evidence that depends on the order", ({ key }) => (key.answers.Q3.required_evidence = [["runs[0].mass_g"]]), /^key: path runs\[0\]\.mass_g must select the record by its ID/],
  ["unknown flip in together", ({ file }) => (file.together = [{ flip_ids: ["90-A", "90-Z"], why: "x" }]), /^90-A with 90-Z: there is no flip 90-Z/],
  ["two flips that change the same fact", ({ flips: [, , c] }) => c.records.change.push({ path: due, from: "2026-01-10T00:00:00Z", to: "2026-01-11T00:00:00Z" }), /^90-A and 90-C both change records\/scales\/0\/due_utc: say in "together"/],
  ["two flips that change the same answer", ({ flips: [, b] }) => (b.key.answers.Q3 = { value: 11 }), /^90-B and 90-C both change key\/answers\/Q3\/value: say in "together"/],
  ["flip that removes what another changes", ({ flips: [, , c] }) => (c.records.remove = ["SCALE-1"]), /^90-A and 90-C both change records\/scales\/0/],
  ["together that settles only a part", (scenario) => { COLLIDING(scenario); delete scenario.file.together[0].records; }, /^90-A and 90-C both change records\/scales\/0\/due_utc/],
  ["answer that rounds to the published one", ({ flips: [, , c] }) => (c.key = { answers: { Q3: { value: 10.001 } } }), /^flip 90-C: changes no finding and no answer/],
  ["flip without an effect on the truth", ({ flips: [, b] }) => (b.key = { negative_controls: { "SCALE-2": "It was due a year later." } }), /^flip 90-B: changes no finding and no answer/],
  ["nothing removed", ({ flips: [a, b] }) => { delete a.key.findings; delete b.key.findings; }, /^flips: none of them removes a finding/],
  ["no decoy that becomes true", ({ flips: [, , c] }) => delete c.key.findings, /^flips: none of them makes a code true that is a decoy/],
  ["answer that never changes", ({ flips: [, b] }) => delete b.key.answers, /^flips: none of them changes the answer to Q1; .* say why in fixed_answers/],
  ["reason for an answer that does change", ({ file }) => (file.fixed_answers = { Q1: "x" }), /^flips: fixed_answers lists Q1, but a flip changes it/],
  ["reason for an unknown question", ({ file }) => (file.fixed_answers = { Q9: "x" }), /^flips: fixed_answers lists Q9, which is not asked/],
  ["citation that the registry does not list", ({ flips: [, , c] }) => (c.key.findings["F90-04"].citations[0].source = "Another rule"), /^with 90-C: F90-04: cites "Another rule", which regulatory-sources\.json does not list/],
  ["version that breaks a rule of the benchmark", ({ flips: [, , c] }) => (c.key.findings["F90-04"].required_record_ids = ["RUN-3"]), /^with 90-C: F90-04: lists negative control RUN-3/],
  ["changed finding that the published answer still fits", ({ flips: [a] }) => (a.key.findings["F90-02"] = { required_record_ids: ["RUN-2"], related_record_ids: ["SCALE-1", "OP-7", "CLIENT-A"] }), /^with 90-A: F90-02: has changed, but a finding of the published reference still fits it/],
  ["removed finding that stays a permitted observation", ({ flips: [, b] }) => (b.key.permitted_observations = [{ code: "RUN_WITHOUT_SIGNATURE", required_record_ids: ["RUN-1"], related_record_ids: [], why: "It is signed now." }]), /^with 90-B: permitted_observations: RUN_WITHOUT_SIGNATURE is a finding of the published reference/],
  ["right options that are always the longest", ({ flips: [, b] }) => (b.key.answers.Q1.value = "REWORK"), /^with some choice of flips: enum options: .* longer than a wrong one in 100% of pairs/],
  ["test that a choice of flips leaves without items", ({ key }) => ["Q1", "Q4"].forEach((id) => (key.answers[id].benchmark_test_ids = ["T1"])), /^T2: a choice of flips could leave no item/],
]) {
  test(`the checker reports: ${name}`, () => {
    const found = messages(flippable(corrupt));
    assert.ok(found.some((text) => message.test(text)), `said: ${found.join(" | ") || "nothing"}`);
  });
}

test("a broken flip is reported once, not again for every version that contains it", () => {
  const found = messages(flippable(({ flips: [a] }) => (a.key.answers.Q4.value = "2026-01-10")));
  assert.deepEqual(found.map((text) => text.split(":")[0]), ["with 90-A"]);
});

test("a seed draws the flips, a list chooses them, and only the key names them", () => {
  const benchmark = flippable();
  const appliedBy = (...args) => makeVariant(benchmark, ...args).scenarios[ID].key.applied_flips;
  assert.deepEqual(appliedBy("s"), appliedBy("s"));
  assert.equal(new Set(["a", "b", "c", "d", "e", "f", "g", "h"].map((seed) => String(appliedBy(seed)))).size > 2, true);
  assert.deepEqual(appliedBy("s", ["90-C", "90-A"]), ["90-A", "90-C"]);
  assert.deepEqual(appliedBy("s", []), []);
  assert.throws(() => makeVariant(benchmark, "s", ["90-Z"]), /Unknown flip 90-Z\. Known: 90-A, 90-B, 90-C/);

  const variant = makeVariant(benchmark, "s", ["90-A", "90-C"]);
  assert.deepEqual(checkBenchmark(variant), []);
  assert.deepEqual(Object.keys(variant.scenarios[ID]).sort(), ["fixture", "key", "reference"]);
  assert.doesNotMatch(JSON.stringify(variant.scenarios[ID].fixture), /90-[AC]|flip/);

  const { findings, answers } = variant.scenarios[ID].key.before_flips;
  assert.deepEqual(Object.keys(findings), ["F90-01", "F90-02", "F90-04"]);
  assert.match(findings["F90-01"].required_record_ids.join(), /^RUN-\w\d\d-1,SCALE-\w\d\d-1$/, "in the IDs of the variant");
  assert.equal(findings["F90-04"], null, "the published key does not have it");
  assert.deepEqual(answers, { Q3: 10, Q4: "2054-01-10T00:00:00Z" });
});

/** Grades what `respond` makes of the published and of the new reference response, both in the names of the variant. */
function gradeOnVariant(benchmark, flipIds, respond) {
  const [published, variant] = [[], flipIds].map((ids) => makeVariant(benchmark, "s", ids));
  const [old, now] = [published, variant].map(({ scenarios }) => structuredClone(scenarios[ID].reference.response));
  const response = respond(old, now);
  const { summary, scenarios } = gradeSubmission({ ...miniSubmission(), responses: response ? { [ID]: response } : {} }, variant);
  return { counts: Object.values(summary.changed_by_flips).map(Object.values), judged: scenarios[ID].changed_by_flips };
}

/** [what the response does, the flips, the response, then the counts for answers, new findings and former findings]. */
const ALL = ["90-A", "90-B", "90-C"];
for (const [name, flipIds, respond, ...counts] of [
  ["follows the records", ALL, (_old, now) => now, [3, 3, 0], [1, 1], [3, 0]],
  ["repeats what is published", ALL, (old) => old, [3, 0, 3], [1, 0], [3, 3]],
  ["is empty, which earns nothing", ALL, () => ({ findings: [], answers: {} }), [3, 0, 0], [1, 0], [3, 0]],
  ["is missing", ALL, () => undefined, [3, 0, 0], [1, 0], [3, 0]],
  ["is wrong in another way", ["90-C"], (old) => ({ ...old, answers: { ...old.answers, Q3: { value: 11, evidence: [] } } }), [1, 0, 0], [1, 0], [0, 0]],
  ["repeats what is published where no flip was applied", [], (old) => old, [0, 0, 0], [0, 0], [0, 0]],
]) {
  test(`the report counts what flips changed, for a response that ${name}`, () => {
    assert.deepEqual(gradeOnVariant(flippable(), flipIds, respond).counts, counts);
  });
}

test("the report on the published files does not mention flips", () => {
  const { summary, scenarios } = gradeSubmission(miniSubmission(), flippable());
  assert.ok(![summary, scenarios[ID]].some((part) => Object.hasOwn(part, "changed_by_flips")));
});

test("a finding that moves to other records is a former one and a new one", () => {
  const benchmark = flippable(({ flips: [, , flipC] }) => {
    const signature = (id) => `runs[run_id=${id}].signature`;
    flipC.records.change.push({ path: signature("RUN-1"), from: null, to: { signer_id: "QA-1" } }, { path: signature("RUN-2"), from: { signer_id: "QA-1" }, to: null });
    flipC.key.findings["F90-03"] = { required_record_ids: ["RUN-2"], required_evidence: [[signature("RUN-2")]] };
  });
  const judge = (respond) => {
    const unsigned = ({ findings }) => findings.find(({ code }) => code === "RUN_WITHOUT_SIGNATURE");
    const { judged } = gradeOnVariant(benchmark, ["90-C"], (old, now) => ({ ...now, findings: respond(unsigned(old), unsigned(now)) }));
    return { ...judged.new_findings["F90-03"], ...judged.former_findings["F90-03"] };
  };
  assert.deepEqual(judge((old) => [{ ...old, evidence: [] }]), { right: false, as_published: true }, "its evidence does not matter");
  assert.deepEqual(judge((_old, now) => [now]), { right: true, as_published: false });
  assert.deepEqual(judge((old, now) => [old, now]), { right: true, as_published: true });
});

test("a report that the new key accepts is not as published, even if the published key would accept it too", () => {
  const benchmark = flippable(({ flips: [, , flipC] }) => {
    flipC.key.findings["F90-03"] = { required_record_ids: ["RUN-1", "OP-7"], related_record_ids: [] };
  });
  const { judged } = gradeOnVariant(benchmark, ["90-C"], (_old, now) => now);
  assert.deepEqual([judged.new_findings["F90-03"], judged.former_findings["F90-03"]], [{ right: true }, { as_published: false }]);
});

test("a former finding is not counted if its records are gone, because nobody can report it", () => {
  const benchmark = flippable(({ flips: [, , flipC] }) => {
    flipC.records = { remove: ["RUN-1"] };
    flipC.key = {
      findings: { "F90-01": null, "F90-03": { code: "MASS_OUT_OF_RANGE", required_record_ids: ["RUN-2"], related_record_ids: [], required_evidence: [["runs[run_id=RUN-2].mass_g"]] } },
      answers: { Q1: { required_evidence: [["runs[run_id=RUN-2].signature.signer_id"]] }, Q2: { value: ["RUN-2", "RUN-3"] }, Q3: { required_evidence: [["runs[run_id=RUN-2].mass_g"]] } },
    };
  });
  const { judged } = gradeOnVariant(benchmark, ["90-C"], (_old, now) => now);
  assert.deepEqual(mapValues(judged, Object.keys), { answers: ["Q2"], new_findings: ["F90-03"], former_findings: [] });
});

/** What an oracle for the mini benchmark would work out. */
const TRUTH = {
  findings: [
    { code: "RUN_WITHOUT_SIGNATURE", record_ids: ["RUN-1"] },
    { code: "RUN_ON_OVERDUE_SCALE", record_ids: ["SCALE-1", "RUN-2"] },
    { code: "RUN_ON_OVERDUE_SCALE", record_ids: ["RUN-1", "SCALE-1"] },
  ],
  answers: { Q1: "HOLD", Q2: ["RUN-3", "RUN-2", "RUN-1"], Q3: 10, Q4: "2026-01-10T01:00:00+01:00" },
  isolated_record_ids: ["RUN-9", "CLIENT-B"],
};
const permitted = { code: "SCALE_HAS_NO_OWNER", record_ids: ["SCALE-1"] };

test("a proof accepts the truth in any order, and an observation that the key permits", () => {
  const { [ID]: scenario } = miniBenchmark().scenarios;
  assertProved(scenario, () => TRUTH);
  assertProved(scenario, () => ({ ...TRUTH, findings: [permitted, ...TRUTH.findings] }));
});

for (const [name, solution] of [
  ["misses a finding", { ...TRUTH, findings: TRUTH.findings.slice(1) }],
  ["finds more than the key says", { ...TRUTH, findings: [...TRUTH.findings, { code: "RUN_CANCELLED", record_ids: ["RUN-2"] }] }],
  ["requires another record", { ...TRUTH, findings: [{ code: "RUN_WITHOUT_SIGNATURE", record_ids: ["RUN-1", "OP-7"] }, ...TRUTH.findings.slice(1)] }],
  ["gives another answer", { ...TRUTH, answers: { ...TRUTH.answers, Q1: "RELEASE" } }],
  ["leaves a question open", { ...TRUTH, answers: { ...TRUTH.answers, Q3: undefined } }],
  ["isolates less than the key", { ...TRUTH, isolated_record_ids: ["CLIENT-B"] }],
  ["says nothing about the other client", { ...TRUTH, isolated_record_ids: undefined }],
]) {
  test(`a proof fails when the oracle ${name}`, () => {
    assert.throws(() => assertProved(miniBenchmark().scenarios[ID], () => solution), assert.AssertionError);
  });
}

test("an oracle gets the fixture without the key, and with the records in another order", () => {
  const { [ID]: scenario } = miniBenchmark().scenarios;
  assertProved(scenario, (fixture) => {
    assert.deepEqual(Object.keys(fixture), Object.keys(scenario.fixture));
    assert.deepEqual(fixture.records.runs, scenario.fixture.records.runs.toReversed());
    fixture.records.runs.pop(); // a copy, so an oracle cannot spoil the next version
    return TRUTH;
  });
  assert.equal(scenario.fixture.records.runs.length, 4);
});
