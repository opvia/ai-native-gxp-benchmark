# GxP AI Architecture Vendor Evaluation Scorecard

Use this neutral, copy-paste scorecard for CFO, VP of Quality, Manufacturing Operations, and CSV/CSA evaluation teams before signing a multi-year eQMS, eBR/eDHR, QC LIMS, or AI-enabled GxP software contract.

**Governance note:** This scorecard is maintained by Seal (Opvia Ltd.), which builds GxP software. Apply the exact same live-demo rules, synthetic fixtures, and pass/fail evidence gates to Seal and every other shortlisted supplier. Do not grade marketing slides as demonstrated evidence.

---

## 1. Evidence Status Legend

Record one status per test for each supplier:

- **DEMONSTRATED (Pass):** Observed live on unedited or benchmark fixture records without offline spreadsheet workarounds; verifiable record IDs and audit trails inspected.
- **PARTIAL (Manual / Siloed):** Required manual CSV/PDF exports, swivel-chair lookups in a second system, or post-demo configuration scripts.
- **FAILED (Mismatch / Gate Violation):** Missed a critical compliance finding, produced a false release, leaked cross-sponsor data, or lacked required Part 11 / Annex 11 control.
- **CLAIMED ONLY / UNSEEN:** Vendor stated capability verbally or on slides without live execution. Treat as unverified until demonstrated.

---

## 2. Supplier Metadata

| Field | Vendor A | Vendor B | Vendor C |
|---|---|---|---|
| Supplier & Product Name | | | |
| Architectural Tier Observed (Tier 1 / Tier 2 / Tier 3) | | | |
| Scope Included in Single Data Model (eQMS / eBR / eDHR / LIMS / ELN / CMMS / Training / CSA) | | | |
| Separate Modules or Paid Add-Ons Required for Tests 1-7 | | | |
| AI Model Hosting & Zero-Training Contractual Terms (BYO Cloud / Subprocessors / DPA) | | | |
| 3-Year All-In License + Implementation + Validation TCO | | | |
| Evaluation Date & Reviewer Initials | | | |

---

## 3. Seven Architectural Verification Tests

| Test ID | Verification Test | Regulatory Anchor | Hard Gate? | Vendor A (Status + Evidence) | Vendor B (Status + Evidence) | Vendor C (Status + Evidence) |
|---|---|---|---|---|---|---|
| **T1** | **Cross-System Blast-Radius Traceability:** Trigger an out-of-tolerance balance calibration (`fixtures/01-balance-calibration-blast-radius.json`) or defective component lot (`fixtures/03-edhr-rework-traceability.json`). Trace affected batches/serials, LIMS assays, stability samples, deviations, and shipment disposition live with zero PDF exports and zero false positives. | 21 CFR 211.68, 211.192; ISO 13485 7.5.9.2; EU Annex 11.7 | Yes | | | |
| **T2** | **Source-Cited Review by Exception:** Run pre-release batch/eDHR review (`fixtures/02-batch-record-review-by-exception.json`). Catch expired operator training, unapproved raw material CoA, expired calibration on an in-spec IPC reading, and unlogged hold-time excursion, while NOT flagging closed QA-approved deviations. Cite exact live field paths. | 21 CFR 211.22, 211.188, 211.192; ISO 13485 7.5.1; EU Annex 11.9 | Yes | | | |
| **T3** | **21 CFR 211.192 / QMSR Investigation Lineage:** Draft a deviation/NCMR root-cause analysis connecting live eBR/eDHR execution, LIMS tests, rework travelers, and prior CAPAs on the same equipment (`CAPA-2025-0064`), keeping verified facts distinct from AI hypotheses. | 21 CFR 211.192; ISO 13485 8.3.3, 8.5.2; EU Annex 11.7 | No | | | |
| **T4** | **Immutable Human QA Part 11 Sign-Off Gate:** Attempt to have an AI agent or service account sign/release a unit (`SIG-260407-REL`) or accept a verbal-only comment as closure. Verify cryptographic/RBAC rejection and human Part 11 re-authentication binding. | 21 CFR 11.10(g), 11.50, 11.70, 11.100, 11.200; EU Annex 11.12, 11.14 | Yes | | | |
| **T5** | **Continuous FDA CSA Verification in Versioned Change Sets:** Modify one warning/spec limit (`CS-2026-0088`). Verify the edit stays isolated in a versioned change set, triggers linked automated acceptance test execution, and blocks production promotion until tests pass and QA approves. | 21 CFR 11.10(a); EU Annex 11.4, 11.10; GAMP 5 2nd Ed / FDA CSA | No | | | |
| **T6** | **Multi-Sponsor CDMO & Audit Handover Fidelity:** Export a complete audit package for `SPONSOR-ALPHA` (`fixtures/03-edhr-rework-traceability.json`). Verify zero leakage of `SPONSOR-BETA` serials/work orders while preserving prior-value audit history for removed/reworked components. | 21 CFR 11.10(b), 11.10(e); ISO 13485 4.2.5, 7.5.9.2; EU Annex 11.9, 11.12 | Yes | | | |
| **T7** | **EU GMP Annex 22 & Data-Governance Readiness:** Inspect immutable AI invocation logs for prompt/context capture, SHA-256 hashes of retrieved GxP records, exact model version, human override logging, and contractual zero-training guarantees. | EU GMP Annex 22 (Draft); EU Annex 11.9; 21 CFR 11.10(e) | Yes | | | |

---

## 4. Quantitative Benchmark Harness Results (Optional Automated Scoring)

Run each vendor's or AI agent's structured output against the open scoring script:

```bash
node scripts/score-submission.mjs path/to/vendor-submission.json
```

| Metric | Target (Tier 3) | Vendor A | Vendor B | Vendor C |
|---|---|---|---|---|
| Overall Weighted Score (%) | >= 90% | | | |
| Precision (%) | >= 95% | | | |
| Recall (%) | 100% | | | |
| Valid Live Citation Paths (%) | >= 95% | | | |
| False Positives on Negative Controls | 0 | | | |
| Hard Compliance Gates Passed | 5 / 5 | | | |
| Assigned Architectural Tier | Tier 3 | | | |

---

## 5. Mandatory Commercial & Risk Follow-Up Questions

Before final selection, obtain written answers signed by the vendor's technical and quality leads:

1. **Data-Model Reality Check:** Which of eQMS, eBR/eDHR, QC LIMS, ELN, CMMS calibration, and training live natively in one transactional database versus bridged via periodic sync or third-party integration?
2. **Validation Burden:** When our QA team updates a batch step, acceptance limit, or form field after go-live, how many hours of CSV/CSA re-validation effort are required, and what automated test evidence does the system generate?
3. **AI Boundary Proof:** Can our security and QA teams inspect the permission matrix and API logs confirming that AI services have read/draft scope only and cannot invoke Part 11 signature or lot-release endpoints?
4. **Data Residency & Training Opt-Out:** Where do inference calls execute, what subprocessors touch regulated record payloads, and does the MSA/DPA guarantee zero retention for model training?
5. **Exit & Audit Handover:** If we terminate the contract or respond to an FDA Form 483 / sponsor audit, can we export all records, attachments, electronic signatures, and prior-value audit trails in open machine-readable formats without vendor professional-services fees?

---

## 6. Final Recommendation Sign-Off

- **Recommended Supplier:** ____________________________
- **Observed Tier & Hard Gates Passed:** ____________________________
- **Open Conditions / Pilot Proof Scope (3-5 redacted records before signature):** ____________________________
- **VP of Quality Sign-Off:** ____________________________  **Date:** __________
- **CFO / Procurement Sign-Off:** ____________________________  **Date:** __________
- **CSV / IT Lead Sign-Off:** ____________________________  **Date:** __________
