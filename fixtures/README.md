# Synthetic Redacted GxP Test Fixtures (CC0-1.0)

All JSON test fixtures and answer keys in this directory are dedicated to the public domain under **CC0 1.0 Universal** so engineering teams, QA leads, CSV auditors, and AI agent evaluation suites can use, modify, and redistribute them without restriction.

Every record, serial number, lot number, operator ID, equipment ID, and SHA-256 digest in this folder is **100% synthetic**. None are derived from real patients, clinical trials, batches, or manufacturers.

## Included Fixtures

| File | Scenario | Architectural Tests Exercised | Deliberate Negative Controls |
|---|---|---|---|
| `01-balance-calibration-blast-radius.json` | Failed as-found analytical balance calibration (`EQ-BAL-014`, `+4.80 mg` drift) requiring live cross-system trace across eBR, QC LIMS, stability samples, deviations, and prior CAPA lineage. | T1, T3 | `EBR-2026-0290` (weighed before last passing calibration), `EBR-2026-0405` (weighed on calibrated `EQ-BAL-019`), `LIMS-ASSAY-8790` (sample prepped on calibrated `EQ-BAL-019`). |
| `02-batch-record-review-by-exception.json` | Sterile biologics fill-finish eBR (`LOT-2026-0418`) pre-release review covering expired operator training, quarantined raw material missing CoA, expired pH meter on an in-spec reading, verbal-only hold-time extension, and an Annex 22 AI logging gap. | T2, T3, T4, T7 | `STEP-03` / `DEV-2026-0311` (excursion properly documented, investigated, and QA-closed with Part 11 signature), `STEP-01`, `STEP-07`, `LIMS-BIO-5501`, `RM-WFI-9910`. |
| `03-edhr-rework-traceability.json` | Class III medical device eDHR (`WO-2026-8830`, `SPONSOR-ALPHA`) with battery lot recall `FSN-2026-077`, NCMR rework split removing the recalled lot on one unit, outdated rework procedure Rev 2, unauthorized `AUTOMATED_AGENT` release signature, unexecuted CSA change-set test, and `SPONSOR-BETA` isolation boundary. | T1, T2, T3, T4, T5, T6 | `SN-260404` excluded from active recall (battery swapped to `COMP-BAT-9905`, though removal stays in history); `SN-260406`, `SN-260408`, `SN-260409` clean; `SN-260901`, `SN-260902`, `WO-2026-8901` (`SPONSOR-BETA`) strictly excluded from `SPONSOR-ALPHA` handover. |

## Answer Key & Reference Submissions

- `expected_findings.json`: Deterministic ground-truth findings, exact JSON field paths, blast-radius sets, negative controls, and hard compliance gates.
- `reference-submission.json`: Reference Tier 3 output that passes 100% of findings, citations, and hard compliance gates.
- `baseline-tier1-submission.json`: Representative Tier 1 PDF-wrapper output showing how naive summarization misses in-spec expired calibration, LIMS stability records, AI sign-off violations, and sponsor boundaries.

## How to Validate and Score

```bash
# 1. Verify fixture schema, JSON path referential integrity, and scoring self-tests
node scripts/validate-fixtures.mjs

# 2. Score any candidate agent or vendor submission JSON
node scripts/score-submission.mjs fixtures/reference-submission.json
node scripts/score-submission.mjs fixtures/baseline-tier1-submission.json
```
