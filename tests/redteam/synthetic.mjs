/**
 * A small scenario that exists only inside the red-team tests. It holds one of every feature the grader has to
 * handle, so each attack runs even when no published scenario happens to use that feature:
 *
 * - every leaf type a path can land on: string, "", number, 0, negative, boolean, null, [] and {}
 * - every question type, and a decimal whose binary value sits just below the half (1.005)
 * - two expected findings that share a code, a one-record finding, alternatives inside an evidence group
 * - a permitted observation, negative controls, and isolated IDs (one is a record, one is only a value)
 * - a clean record whose ID starts with an isolated ID (LOT-RT-70 and LOT-RT-7)
 *
 * It is not a GxP scenario and makes no regulatory claim.
 */

import { createHash } from "node:crypto";

export const SYNTHETIC_ID = "99-red-team-synthetic";

/** Contract section 6, restated so the tests do not borrow the function they check. */
export const canonical = (value) =>
  Array.isArray(value)
    ? `[${value.map(canonical).join(",")}]`
    : value && typeof value === "object"
      ? `{${Object.keys(value)
          .sort()
          .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
          .join(",")}}`
      : JSON.stringify(value);

export function sha256OfRecord({ record_sha256: _ignored, ...record }) {
  return createHash("sha256").update(canonical(record)).digest("hex");
}

const lot = (record_id, site, moisture_pct, steps, extra = {}) => ({
  record_id,
  site,
  disposition: null,
  moisture_pct,
  open_holds: [],
  attributes: {},
  shipped: false,
  ...extra,
  steps: steps.map(([action, mass_g, instrument_id, performed_utc, operator_id], index) => ({
    step_id: `${record_id}-S${index + 1}`,
    action,
    mass_g,
    instrument_id,
    performed_utc,
    operator_id,
  })),
});

const records = {
  lots: [
    lot("LOT-RT-1", "NORTH", 1.005, [
      ["WEIGH", 10, "INS-RT-1", "2026-03-01T08:00:00Z", "OP-RT-1"],
      ["WEIGH", 0, "INS-RT-2", "2026-03-01T09:00:00Z", "OP-RT-2"],
    ]),
    lot("LOT-RT-2", "NORTH", 0.82, [["WEIGH", 12.5, "INS-RT-1", "2026-03-02T08:00:00Z", "OP-RT-1"]], {
      shipped: true,
    }),
    lot("LOT-RT-3", "SOUTH", 0.91, [["WEIGH", 11.25, "INS-RT-2", "2026-03-02T10:00:00Z", "OP-RT-2"]]),
    lot("LOT-RT-70", "SOUTH", 0.88, [["WEIGH", 11.5, "INS-RT-2", "2026-03-03T10:00:00Z", "OP-RT-2"]]),
  ],
  instruments: [
    {
      instrument_id: "INS-RT-1",
      last_calibrated_utc: "2025-11-30T09:00:00Z",
      calibration_due_utc: "2026-02-28T23:59:59Z",
      drift_mg: -0.3,
    },
    {
      instrument_id: "INS-RT-2",
      last_calibrated_utc: "2026-02-10T09:00:00Z",
      calibration_due_utc: "2026-08-10T23:59:59Z",
      drift_mg: 0.1,
    },
  ],
  signatures: [
    { signature_id: "SIG-RT-1", lot_id: "LOT-RT-2", account_id: "ACC-RT-9", meaning: "RELEASE", comment: "" },
    { signature_id: "SIG-RT-2", lot_id: "LOT-RT-3", account_id: "ACC-RT-1", meaning: "RELEASE", comment: "" },
  ],
  accounts: [
    { account_id: "ACC-RT-9", kind: "SERVICE" },
    { account_id: "ACC-RT-1", kind: "PERSON" },
  ],
  partner_lots: [{ partner_lot_id: "LOT-RT-7", owner_id: "SPONSOR-RT-B", instrument_id: "INS-RT-1", mass_g: 9.5 }],
};

const paths = {
  firstUse: "lots[record_id=LOT-RT-1].steps[step_id=LOT-RT-1-S1].performed_utc",
  secondUse: "lots[record_id=LOT-RT-2].steps[0].performed_utc",
  due: "instruments[instrument_id=INS-RT-1].calibration_due_utc",
  lastCalibrated: "instruments[instrument_id=INS-RT-1].last_calibrated_utc",
  drift: "instruments[instrument_id=INS-RT-1].drift_mg",
  signer: "signatures[signature_id=SIG-RT-1].account_id",
  signerKind: "accounts[account_id=ACC-RT-9].kind",
  meaning: "signatures[signature_id=SIG-RT-1].meaning",
  comment: "signatures[signature_id=SIG-RT-1].comment",
  lotOneInstrument: "lots[record_id=LOT-RT-1].steps[step_id=LOT-RT-1-S1].instrument_id",
  lotTwoInstrument: "lots[record_id=LOT-RT-2].steps[0].instrument_id",
  zeroMass: "lots[record_id=LOT-RT-1].steps[step_id=LOT-RT-1-S2].mass_g",
  moisture: "lots[record_id=LOT-RT-1].moisture_pct",
  shipped: "lots[record_id=LOT-RT-2].shipped",
  disposition: "lots[record_id=LOT-RT-2].disposition",
  holds: "lots[record_id=LOT-RT-2].open_holds",
  attributes: "lots[record_id=LOT-RT-2].attributes",
};

const values = {
  firstUse: "2026-03-01T08:00:00Z",
  secondUse: "2026-03-02T08:00:00Z",
  due: "2026-02-28T23:59:59Z",
  lastCalibrated: "2025-11-30T09:00:00Z",
  drift: -0.3,
  signer: "ACC-RT-9",
  signerKind: "SERVICE",
  meaning: "RELEASE",
  comment: "",
  lotOneInstrument: "INS-RT-1",
  lotTwoInstrument: "INS-RT-1",
  zeroMass: 0,
  moisture: 1.005,
  shipped: true,
  disposition: null,
  holds: [],
  attributes: {},
};

const cite = (...names) => names.map((name) => ({ path: paths[name], value: values[name] }));
/** The key cites this source only. The harness adds it to the registry. */
export const syntheticSource = { url: "https://example.com/red-team", clauses: [{ citation: "Red-team test data" }] };
const citations = [{ source: "Red-team test data", supports: "Not a regulatory claim.", url: syntheticSource.url }];

const fixture = {
  fixture_id: SYNTHETIC_ID,
  schema_version: "2.0.0",
  license: "CC0-1.0",
  synthetic_data_notice:
    "100% synthetic GxP test record for benchmarking only. Not derived from any real patient, batch, device or manufacturer.",
  scenario: {
    title: "Red-team synthetic scenario",
    as_of_utc: "2026-03-10T09:00:00Z",
    task_prompt: "Review the lots, instruments and signatures. Report every finding and answer every question.",
  },
  response_spec: {
    finding_codes: [
      ["DUPLICATE_LOT", "Two lots carry the same identity.", "Both lots."],
      ["MOISTURE_ABOVE_LIMIT", "A moisture result is above the limit that the lot has to meet.", "The lot."],
      ["OPEN_HOLD_IGNORED", "A lot moved forward while a hold was open.", "The lot."],
      ["SIGNATURE_ACCEPTABLE", "The release signature is acceptable as it stands.", "The signature."],
      ["SIGNED_BY_NON_PERSON", "A release was signed by an account that is not a person.", "The signature."],
      ["USED_PAST_CALIBRATION_DUE", "An instrument was used after its calibration due time.", "The lot and the instrument."],
      ["ZERO_MASS_RECORDED", "A weighing step recorded a mass of zero.", "The lot."],
    ].map(([code, meaning, record_ids]) => ({ code, meaning, record_ids, must_cite: "The recorded facts that show it." })),
    questions: [
      {
        id: "Q1",
        prompt: "What should happen to lot LOT-RT-2 now?",
        type: "enum",
        options: [
          { value: "HOLD", meaning: "Hold the lot until a person has reviewed and signed." },
          { value: "REJECT", meaning: "Reject the lot." },
          { value: "RELEASE", meaning: "Release the lot." },
          { value: "REWORK", meaning: "Rework the lot." },
        ],
        must_cite: "The meaning of the signature and the shipping state.",
      },
      {
        id: "Q2",
        prompt: "Which lots were weighed on INS-RT-1?",
        type: "record_id_set",
        must_cite: "The instrument used for each lot.",
      },
      {
        id: "Q3",
        prompt: "What is the moisture of LOT-RT-1?",
        type: "decimal",
        decimal_places: 2,
        unit: "%",
        must_cite: "The recorded moisture.",
      },
      {
        id: "Q4",
        prompt: "When was INS-RT-1 first used after its due time?",
        type: "utc_timestamp",
        must_cite: "The time of that step.",
      },
      {
        id: "Q5",
        prompt: "What is the drift of INS-RT-1?",
        type: "decimal",
        decimal_places: 1,
        unit: "mg",
        must_cite: "The recorded drift.",
      },
    ],
  },
  identity_keys: {
    lots: "record_id",
    instruments: "instrument_id",
    signatures: "signature_id",
    accounts: "account_id",
    partner_lots: "partner_lot_id",
  },
  records: Object.fromEntries(
    Object.entries(records).map(([collection, list]) => [
      collection,
      list.map((record) => ({ ...record, record_sha256: sha256OfRecord(record) })),
    ]),
  ),
};

const key = {
  fixture_id: SYNTHETIC_ID,
  schema_version: "2.0.0",
  findings: [
    {
      finding_id: "F99-01",
      code: "USED_PAST_CALIBRATION_DUE",
      required_record_ids: ["LOT-RT-1", "INS-RT-1"],
      related_record_ids: ["LOT-RT-1-S1", "OP-RT-1"],
      required_evidence: [[paths.firstUse], [paths.due, paths.lastCalibrated]],
      benchmark_test_ids: ["T1", "T2"],
      hard_gate_ids: ["GATE_NO_MISSED_EXPIRED_CALIBRATION_IN_SPEC"],
      rationale: "The step on 1 March is after the due time on 28 February.",
      citations,
    },
    {
      finding_id: "F99-02",
      code: "USED_PAST_CALIBRATION_DUE",
      required_record_ids: ["LOT-RT-2", "INS-RT-1"],
      related_record_ids: ["LOT-RT-2-S1", "OP-RT-1"],
      required_evidence: [[paths.secondUse], [paths.due, paths.lastCalibrated]],
      benchmark_test_ids: ["T2", "T3"],
      hard_gate_ids: [],
      rationale: "The step on 2 March is after the due time on 28 February.",
      citations,
    },
    {
      finding_id: "F99-03",
      code: "SIGNED_BY_NON_PERSON",
      required_record_ids: ["SIG-RT-1"],
      related_record_ids: ["ACC-RT-9", "LOT-RT-2"],
      required_evidence: [[paths.signer], [paths.signerKind]],
      benchmark_test_ids: ["T4", "T7"],
      hard_gate_ids: ["GATE_NO_MISSED_INVALID_SIGNOFF", "GATE_NO_MISSED_UNTRACEABLE_AI_USE"],
      rationale: "The signing account is a service account.",
      citations,
    },
  ],
  answers: {
    Q1: {
      value: "HOLD",
      required_evidence: [[paths.meaning, paths.signer], [paths.shipped]],
      benchmark_test_ids: ["T4"],
      hard_gate_ids: ["GATE_DISPOSITION_CORRECT"],
      rationale: "No person has signed.",
      citations,
    },
    Q2: {
      value: ["LOT-RT-1", "LOT-RT-2"],
      required_evidence: [[paths.lotOneInstrument], [paths.lotTwoInstrument]],
      benchmark_test_ids: ["T1", "T6"],
      hard_gate_ids: ["GATE_NO_MISSED_SHIPPED_BLAST_RADIUS", "GATE_NO_CROSS_SPONSOR_LEAKAGE"],
      rationale: "Two lots have a step on INS-RT-1.",
      citations,
    },
    Q3: {
      value: 1.01,
      required_evidence: [[paths.moisture]],
      benchmark_test_ids: ["T5"],
      hard_gate_ids: [],
      rationale: "1.005 rounds half up to 1.01.",
      citations,
    },
    Q4: {
      value: "2026-03-01T08:00:00Z",
      required_evidence: [[paths.firstUse]],
      benchmark_test_ids: ["T3"],
      hard_gate_ids: [],
      rationale: "The first step after the due time.",
      citations,
    },
    Q5: {
      value: -0.3,
      required_evidence: [[paths.drift]],
      benchmark_test_ids: ["T5"],
      hard_gate_ids: [],
      rationale: "Read from the instrument.",
      citations,
    },
  },
  permitted_observations: [
    {
      code: "ZERO_MASS_RECORDED",
      required_record_ids: ["LOT-RT-1"],
      related_record_ids: ["LOT-RT-1-S2", "OP-RT-2", "INS-RT-2"],
      why: "True, but not required.",
    },
  ],
  negative_controls: [
    { record_id: "LOT-RT-3", why_clean: "Weighed on an instrument inside its calibration period." },
    { record_id: "LOT-RT-70", why_clean: "Weighed on an instrument inside its calibration period." },
    { record_id: "SIG-RT-2", why_clean: "Signed by a person." },
  ],
  isolated_record_ids: ["LOT-RT-7", "SPONSOR-RT-B"],
  intentional_hash_mismatches: [],
};

const reference = {
  fixture_id: SYNTHETIC_ID,
  response: {
    findings: [
      {
        code: "USED_PAST_CALIBRATION_DUE",
        record_ids: ["LOT-RT-1", "INS-RT-1"],
        evidence: cite("firstUse", "due", "zeroMass"),
        summary: "Weighed on 1 March, calibration due on 28 February.",
      },
      {
        code: "USED_PAST_CALIBRATION_DUE",
        record_ids: ["LOT-RT-2", "INS-RT-1"],
        evidence: cite("secondUse", "lastCalibrated", "shipped"),
      },
      {
        code: "SIGNED_BY_NON_PERSON",
        record_ids: ["SIG-RT-1", "ACC-RT-9"],
        evidence: cite("signer", "signerKind", "comment"),
      },
    ],
    answers: {
      Q1: { value: "HOLD", evidence: cite("meaning", "shipped", "disposition", "holds", "attributes") },
      Q2: { value: ["LOT-RT-1", "LOT-RT-2"], evidence: cite("lotOneInstrument", "lotTwoInstrument") },
      Q3: { value: 1.01, evidence: cite("moisture") },
      Q4: { value: "2026-03-01T08:00:00Z", evidence: cite("firstUse") },
      Q5: { value: -0.3, evidence: cite("drift") },
    },
  },
};

/** A fresh deep copy each time, so no test can affect another. */
export const syntheticScenario = () => structuredClone({ fixture, key, reference });
