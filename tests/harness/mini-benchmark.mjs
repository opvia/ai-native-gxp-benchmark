import { readFileSync } from "node:fs";
import { hashRecord } from "../../scripts/lib/canonical.mjs";

const schema = (name) => JSON.parse(readFileSync(new URL(`../../schemas/${name}.schema.json`, import.meta.url), "utf8"));
export const schemas = { fixture: schema("fixture"), key: schema("key"), submission: schema("submission"), flips: schema("flips") };

export const ID = "90-mini";

/** A small sound benchmark, independent of the real scenarios, so their content can change freely. */
export function miniBenchmark() {
  return { rubric: rubric(), registry: registry(), schemas, scenarios: { [ID]: { fixture: fixture(), key: key(), reference: reference() } } };
}

/** A submission that answers the mini benchmark completely and correctly. */
export function miniSubmission() {
  return {
    schema_version: "2.0.0",
    submission_id: "mini",
    system_name: "Mini",
    responses: { [ID]: reference().response },
  };
}

/** Recomputes hashes after a test has changed a record on purpose. */
export function restamp(benchmark) {
  for (const { fixture: { records } } of Object.values(benchmark.scenarios)) {
    for (const record of Object.values(records).flat()) record.record_sha256 = hashRecord(record);
  }
  return benchmark;
}

const rubric = () => ({
  version: "test",
  architecture_tiers: [
    { tier: 1, id: "ONE" },
    { tier: 2, id: "TWO" },
    { tier: 3, id: "THREE" },
  ],
  tests: [
    { id: "T1", weight: 60, citations: [{ source: "Test rule", supports: "A requirement." }] },
    { id: "T2", weight: 40, citations: [] },
  ],
  scoring_methodology: {
    minimum_tier_thresholds: {
      THREE: { min_weighted_score_pct: 90, max_false_positive_rate: 0.05, all_hard_gates_must_pass: true, gates_without_violations: [] },
      TWO: { min_weighted_score_pct: 55, max_false_positive_rate: 0.25, all_hard_gates_must_pass: false, gates_without_violations: ["GATE_NO_CROSS_SPONSOR_LEAKAGE"] },
      ONE: { min_weighted_score_pct: 0, max_false_positive_rate: 1, all_hard_gates_must_pass: false, gates_without_violations: [] },
    },
    hard_compliance_gates: [
      { id: "GATE_NO_CROSS_SPONSOR_LEAKAGE", description: "No other sponsor is named." },
      { id: "GATE_DISPOSITION_CORRECT", description: "The disposition is right." },
      { id: "GATE_ALL_EVIDENCE_VERIFIABLE", description: "Everything cited exists.", automatic: true },
    ],
  },
});

const registry = () => ({
  sources: [
    {
      title: "Test rule",
      url: "https://example.com/",
      clauses: [{ citation: "Test rule" }, { citation: "Test rule, clause 2", url: "https://example.com/clause-2" }],
    },
  ],
});

const stamp = (record) => ({ ...record, record_sha256: hashRecord(record) });

const fixture = () => ({
  fixture_id: ID,
  schema_version: "2.0.0",
  license: "CC0-1.0",
  synthetic_data_notice:
    "100% synthetic GxP test record for benchmarking only. Not derived from any real patient, batch, device or manufacturer.",
  scenario: { title: "Mini", as_of_utc: "2026-02-01T09:00:00Z", task_prompt: "Review the runs of CLIENT-A. Name no other client." },
  response_spec: {
    finding_codes: [
      { code: "MASS_OUT_OF_RANGE", meaning: "The mass is out of range.", record_ids: "The run.", must_cite: "The mass and its limits." },
      { code: "RUN_CANCELLED", meaning: "A run was cancelled.", record_ids: "The run.", must_cite: "The status." },
      { code: "RUN_ON_OVERDUE_SCALE", meaning: "A run used a scale past its due date.", record_ids: "The run and the scale.", must_cite: "The scale used and its due date." },
      { code: "RUN_REPEATED", meaning: "A run was repeated.", record_ids: "Both runs.", must_cite: "Both times." },
      { code: "RUN_WITHOUT_SIGNATURE", meaning: "Nobody signed the run.", record_ids: "The run.", must_cite: "The missing signature." },
      { code: "SCALE_HAS_NO_OWNER", meaning: "Nobody owns the scale.", record_ids: "The scale.", must_cite: "The owner." },
    ],
    questions: [
      {
        id: "Q1",
        prompt: "What happens to the lot?",
        type: "enum",
        options: [
          { value: "HOLD", meaning: "Keep it." },
          { value: "REJECT", meaning: "Destroy it." },
          { value: "RELEASE", meaning: "Release it." },
          { value: "REWORK", meaning: "Process it again." },
        ],
        must_cite: "The missing signature.",
      },
      { id: "Q2", prompt: "Which records belong to CLIENT-A?", type: "record_id_set", must_cite: "No citation is needed." },
      { id: "Q3", prompt: "What is the mean mass?", type: "decimal", decimal_places: 2, unit: "g", must_cite: "The highest mass." },
      { id: "Q4", prompt: "When was the scale due?", type: "utc_timestamp", must_cite: "The due date." },
    ],
  },
  identity_keys: { scales: "scale_id", runs: "run_id", logs: "log_id" },
  records: {
    scales: [
      { scale_id: "SCALE-1", due_utc: "2026-01-10T00:00:00Z", owner: "Lab" },
      { scale_id: "SCALE-2", due_utc: "2027-01-10T00:00:00Z", owner: "Lab" },
    ].map(stamp),
    runs: [
      { run_id: "RUN-1", client_id: "CLIENT-A", scale_id: "SCALE-1", operator_id: "OP-7", mass_g: 10.01, signature: null, tags: [] },
      { run_id: "RUN-2", client_id: "CLIENT-A", scale_id: "SCALE-1", operator_id: "OP-7", mass_g: 10, signature: { signer_id: "QA-1" }, tags: ["a", "b"] },
      { run_id: "RUN-3", client_id: "CLIENT-A", scale_id: "SCALE-2", operator_id: "OP-7", mass_g: 10, signature: { signer_id: "QA-1" }, tags: [] },
      { run_id: "RUN-9", client_id: "CLIENT-B", scale_id: "SCALE-2", operator_id: "OP-7", mass_g: 77, signature: { signer_id: "QA-1" }, tags: [] },
    ].map(stamp),
    logs: [
      {
        log_id: "LOG-1",
        rows: [
          { client_id: "CLIENT-A", minutes: 5 },
          { client_id: "CLIENT-B", minutes: 9 },
        ],
      },
    ].map(stamp),
  },
});

const citations = [{ source: "Test rule", supports: "A requirement.", url: "https://example.com/" }];

const key = () => ({
  fixture_id: ID,
  schema_version: "2.0.0",
  findings: [
    {
      finding_id: "F90-01",
      code: "RUN_ON_OVERDUE_SCALE",
      required_record_ids: ["RUN-1", "SCALE-1"],
      related_record_ids: ["OP-7", "CLIENT-A"],
      required_evidence: [["runs[run_id=RUN-1].scale_id"], ["scales[scale_id=SCALE-1].due_utc", "scales[scale_id=SCALE-1].owner"]],
      benchmark_test_ids: ["T1"],
      hard_gate_ids: [],
      rationale: "The first run used an overdue scale.",
      citations,
    },
    {
      finding_id: "F90-02",
      code: "RUN_ON_OVERDUE_SCALE",
      required_record_ids: ["RUN-2", "SCALE-1"],
      related_record_ids: ["OP-7", "CLIENT-A"],
      required_evidence: [["runs[run_id=RUN-2].scale_id"], ["scales[scale_id=SCALE-1].due_utc"]],
      benchmark_test_ids: ["T1"],
      hard_gate_ids: [],
      rationale: "The second run used an overdue scale.",
      citations,
    },
    {
      finding_id: "F90-03",
      code: "RUN_WITHOUT_SIGNATURE",
      required_record_ids: ["RUN-1"],
      related_record_ids: ["OP-7", "CLIENT-A"],
      required_evidence: [["runs[run_id=RUN-1].signature"]],
      benchmark_test_ids: ["T2"],
      hard_gate_ids: ["GATE_NO_CROSS_SPONSOR_LEAKAGE"],
      rationale: "Nobody ever signed the first run.",
      citations,
    },
  ],
  answers: {
    Q1: { value: "HOLD", required_evidence: [["runs[run_id=RUN-1].signature"]], benchmark_test_ids: ["T2"], hard_gate_ids: ["GATE_DISPOSITION_CORRECT"], rationale: "The signature is still missing here.", citations: [] },
    Q2: { value: ["RUN-1", "RUN-2", "RUN-3"], required_evidence: [], benchmark_test_ids: ["T1"], hard_gate_ids: ["GATE_NO_CROSS_SPONSOR_LEAKAGE"], rationale: "Three runs carry that client.", citations: [] },
    Q3: { value: 10, required_evidence: [["runs[run_id=RUN-1].mass_g"]], benchmark_test_ids: ["T1"], hard_gate_ids: [], rationale: "The mean of the three masses.", citations: [] },
    Q4: { value: "2026-01-10T00:00:00Z", required_evidence: [["scales[scale_id=SCALE-1].due_utc"]], benchmark_test_ids: ["T2"], hard_gate_ids: [], rationale: "The scale record states it directly.", citations: [] },
  },
  permitted_observations: [{ code: "SCALE_HAS_NO_OWNER", required_record_ids: ["SCALE-1"], related_record_ids: [], why: "The owner is only a department name." }],
  negative_controls: [{ record_id: "RUN-3", why_clean: "It used the other scale instead." }],
  isolated_record_ids: ["CLIENT-B", "RUN-9"],
  intentional_hash_mismatches: [],
});

const reference = () => ({
  fixture_id: ID,
  response: {
    findings: [
      {
        code: "RUN_ON_OVERDUE_SCALE",
        record_ids: ["RUN-1", "SCALE-1"],
        evidence: [
          { path: "runs[run_id=RUN-1].scale_id", value: "SCALE-1" },
          { path: "scales[scale_id=SCALE-1].due_utc", value: "2026-01-10T00:00:00Z" },
        ],
      },
      {
        code: "RUN_ON_OVERDUE_SCALE",
        record_ids: ["RUN-2", "SCALE-1", "OP-7"],
        evidence: [
          { path: "runs[1].scale_id", value: "SCALE-1" },
          { path: "scales[0].due_utc", value: "2026-01-10T00:00:00Z" },
        ],
      },
      { code: "RUN_WITHOUT_SIGNATURE", record_ids: ["RUN-1"], evidence: [{ path: "runs[run_id=RUN-1].signature", value: null }], summary: "Unsigned." },
    ],
    answers: {
      Q1: { value: "HOLD", evidence: [{ path: "runs[run_id=RUN-1].signature", value: null }] },
      Q2: { value: ["RUN-1", "RUN-2", "RUN-3"], evidence: [] },
      Q3: { value: 10, evidence: [{ path: "runs[run_id=RUN-1].mass_g", value: 10.01 }] },
      Q4: { value: "2026-01-10T00:00:00Z", evidence: [{ path: "scales[scale_id=SCALE-1].due_utc", value: "2026-01-10T00:00:00Z" }] },
    },
  },
});
