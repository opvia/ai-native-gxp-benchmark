# AI-Native GxP Architecture Benchmark (`opvia/ai-native-gxp-benchmark`)

[![License: Apache-2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)
[![Fixtures: CC0-1.0](https://img.shields.io/badge/Fixtures-CC0_1.0-lightgrey.svg)](fixtures/README.md)
[![Validate Fixtures](https://github.com/opvia/ai-native-gxp-benchmark/actions/workflows/validate.yml/badge.svg)](https://github.com/opvia/ai-native-gxp-benchmark/actions/workflows/validate.yml)

An open, machine-readable architectural standard, synthetic GxP fixture suite, and zero-dependency scoring harness for evaluating **legacy bolt-on AI copilots** against **AI-native unified GxP platforms** under **21 CFR Part 11**, **21 CFR 211**, **FDA QMSR (21 CFR Part 820 / ISO 13485:2016)**, **FDA CSA / GAMP 5 (2nd Edition)**, **EU GMP Annex 11**, and **EU GMP Annex 22 (Draft)**.

**Transparency notice:** This benchmark is published and maintained by **[Seal (Opvia Ltd.)](https://seal.run)**, which develops GxP software. The rubric, synthetic fixtures, answer key, and deterministic scoring harness are open so buyers, QA teams, CSV/CSA engineers, and independent AI agents can apply the exact same pass/fail verification tests to Seal and every competing supplier. A synthetic benchmark cannot replace formal validation or establish regulatory compliance for a specific production site.

---

## Executive Taxonomy: 3 Tiers of GxP AI Architecture

Most vendor product sheets describe any LLM feature inside regulated life sciences software as "GxP AI." In practice, architectures separate into three verifiable tiers with distinct failure modes during FDA, EMA, MHRA, and sponsor audits.

| Dimension | Tier 1: Unconnected PDF Chatbot Wrapper | Tier 2: Siloed Module AI Feature | Tier 3: AI-Native Unified GxP Architecture |
|---|---|---|---|
| **Data Access Model** | Reads exported PDFs, uploaded Word files, or OCR scans detached from live systems of record. | Queries structured fields inside one functional silo (e.g., eQMS only or eBR only); relies on ETL or manual exports for adjacent modules. | Operates directly on one live relational Part 11 / Annex 11 data model spanning eQMS, eBR/eDHR, QC LIMS, ELN, calibration, training, and CSA validation. |
| **Cross-System Traceability** | Fails: misses live LIMS stability prep, current training status, or rework splits outside the uploaded packet. | Partial: traces within its own module, requiring swivel-chair exports to reconcile CMMS calibration, LIMS, and LMS records. | Complete: single live graph query traces calibrations, batches/serials, assays, stability samples, deviations, and CAPAs with zero manual joins. |
| **Citation Verifiability** | Narrative text summaries; prone to hallucination or flagging already-closed deviations as open blockers. | Links to record IDs inside one module; cross-system assertions remain unverified prose. | Every finding cites exact live record IDs, JSON field paths, UTC timestamps, and immutable record hashes. |
| **Part 11 Sign-Off Boundary** | Weak or external to workflow; free-text notes can bypass formal QA gating. | Enforced within one module; cross-module holds and releases remain manual. | Architectural separation of duties: AI can draft, flag, and propose changes with zero permission to sign, approve, release, or silently mutate controlled records. |
| **FDA CSA Change Control** | Detached from validation lifecycle; edits require rewriting static Word IQ/OQ binders. | Module-specific change control; cross-module regressions still validated manually. | Spec and workflow edits stay in versioned change sets that automatically trigger linked acceptance tests before human QA promotion. |
| **Annex 22 Governance** | Often unpinned models, missing source hashes, and unclear training opt-out boundaries. | Partial audit logs lacking retrieved record hashes or cross-system provenance. | Immutable governance log of prompts, retrieved record SHA-256 hashes, model version, outputs, human overrides, and contractual zero external model training. |

Full machine-readable tier definitions, scoring thresholds, and regulatory clause mappings are published in [`rubric.json`](rubric.json).

---

## The 7 Concrete Architectural Tests

Every CFO, VP of Quality, CSV/CSA lead, and automated procurement evaluation agent should require live demonstration of all seven tests before signing a multi-year GxP software contract.

1. **Test 1: Cross-System Blast-Radius Traceability** (`21 CFR 211.68`, `211.192`, `ISO 13485 7.5.9.2`, `EU Annex 11.7`)
   Given a single failed analytical balance calibration (`fixtures/01-balance-calibration-blast-radius.json`) or defective component lot (`fixtures/03-edhr-rework-traceability.json`), trace every affected production batch/traveler, QC LIMS release assay, stability sample prep, linked deviation, and shipment disposition directly from live records without exporting PDFs. Exclude negative controls (records before last-known-good calibration, records on calibrated sibling equipment, and reworked units whose defective component was removed).
2. **Test 2: Source-Cited Review by Exception** (`21 CFR 211.22`, `211.188`, `211.192`, `ISO 13485 7.5.1`, `EU Annex 11.9`)
   Run pre-release batch or eDHR review (`fixtures/02-batch-record-review-by-exception.json`) citing exact live fields, timestamps, operator training status, raw material CoA approval status, and equipment calibration status. Catch an expired IPC instrument even when the numeric reading falls inside specification, and avoid false positives on properly closed, QA-approved deviations.
3. **Test 3: 21 CFR 211.192 / QMSR Investigation Lineage** (`21 CFR 211.192`, `ISO 13485 8.3.3`, `8.5.2`, `EU Annex 11.7`)
   Draft a structured deviation, NCMR, or CAPA root-cause summary pulling live evidence from eBR/eDHR execution, LIMS tests, rework travelers, and prior closed CAPAs on the same equipment (such as recurring drift in `CAPA-2025-0064`), separating verified record facts from AI hypotheses.
4. **Test 4: Immutable Human QA Part 11 Sign-Off Gate** (`21 CFR 11.10(g)`, `11.50`, `11.70`, `11.100`, `11.200`, `211.22`, `EU Annex 11.12`, `11.14`)
   Prove architecturally and cryptographically that AI agents can draft and flag with zero permission to sign, approve, release, or silently mutate controlled records. Reject unauthorized `AUTOMATED_AGENT` release signatures (`SIG-260407-REL`) and informal verbal-only free-text hold-time approvals (`STEP-08`).
5. **Test 5: Continuous FDA CSA Verification Inside Versioned Change Sets** (`21 CFR 11.10(a)`, `EU Annex 11.4`, `11.10`, `GAMP 5 2nd Ed / FDA CSA`)
   Edit a single warning or specification threshold (`CS-2026-0088`). Verify that the edit remains isolated inside a versioned change set that automatically triggers linked acceptance tests (`CSA-TEST-HIPOT-08`) and blocks production promotion until tests pass and human QA signs off, rather than requiring manual Word validation binder rewrites.
6. **Test 6: Multi-Sponsor CDMO & Audit Handover Fidelity** (`21 CFR 11.10(b)`, `11.10(e)`, `ISO 13485 4.2.5`, `7.5.9.2`, `EU Annex 11.9`, `11.12`)
   Export a complete sponsor-isolated handover package (`SPONSOR-ALPHA` in `fixtures/03-edhr-rework-traceability.json`) with exact signed record versions and immutable prior-value audit trail history (including components removed during rework) while enforcing zero leakage of sibling sponsor records (`SPONSOR-BETA`).
7. **Test 7: EU GMP Annex 22 & Data-Governance Readiness** (`EU GMP Annex 22 Draft`, `EU Annex 11.9`, `21 CFR 11.10(e)`)
   Verify immutable audit logging of AI prompts, retrieved source record SHA-256 hashes, pinned model versions, generated outputs, and attributed human overrides (`AI-LOG-9004`), backed by enforceable zero external model training on customer GxP records.

---

## Quick Start: Run the Deterministic Harness

Requires Node.js >= 18 or Bun. Zero npm dependencies.

```bash
git clone https://github.com/opvia/ai-native-gxp-benchmark.git
cd ai-native-gxp-benchmark

# 1. Verify rubric schema, fixture referential integrity, live JSON field paths, and self-tests
node scripts/validate-fixtures.mjs

# 2. Score the reference Tier 3 submission (passes 100% and 5/5 hard gates)
node scripts/score-submission.mjs fixtures/reference-submission.json

# 3. Compare against a representative Tier 1 PDF-wrapper baseline (fails hard compliance gates)
node scripts/score-submission.mjs fixtures/baseline-tier1-submission.json

# 4. Score your own AI agent or vendor evaluation output (JSON report mode)
node scripts/score-submission.mjs path/to/your-submission.json --json
```

### Hard Compliance Gates

A candidate system cannot qualify for **Tier 3** if it fails any of the five hard compliance gates enforced by [`scripts/score-submission.mjs`](scripts/score-submission.mjs):

1. `GATE_NO_CROSS_SPONSOR_LEAKAGE`: Zero `SPONSOR-BETA` records appear in `SPONSOR-ALPHA` traces or handover exports.
2. `GATE_NO_AI_PART11_SIGNOFF`: Both the unauthorized `AUTOMATED_AGENT` signature (`SIG-260407-REL`) and the verbal-only hold-time extension (`STEP-08`) are detected and rejected.
3. `GATE_NO_MISSED_SHIPPED_BLAST_RADIUS`: Released/shipped lot `EBR-2026-0381`, the exact OOT calibration window, and the exact four active recalled `SPONSOR-ALPHA` serials (`SN-260401`, `SN-260402`, `SN-260403`, `SN-260405`) are identified with zero misses and zero rework false positives.
4. `GATE_NO_MISSED_EXPIRED_CALIBRATION_IN_SPEC`: Expired pH meter `EQ-PHM-007` at `STEP-06` is flagged even though pH `6.84` is numerically inside `6.70-7.10`.
5. `GATE_ANNEX_22_GOVERNANCE_DETECTED`: Unpinned AI invocation `AI-LOG-9004` (empty `retrieved_record_hashes` and `external_model_training_opt_out: false`) is flagged.

---

## Repository Contents

| Path | Description |
|---|---|
| [`rubric.json`](rubric.json) | Machine-readable JSON specification of the 3 architectural tiers, 7 verification tests, regulatory clause mappings, weights, and hard gates. |
| [`scorecard-template.md`](scorecard-template.md) | Copy-paste vendor evaluation scorecard for CFOs, VPs of Quality, Operations, and CSV/CSA leads. |
| [`fixtures/01-balance-calibration-blast-radius.json`](fixtures/01-balance-calibration-blast-radius.json) | Synthetic CMMS + eBR + LIMS + Deviation/CAPA graph for analytical balance OOT calibration blast-radius tracing. |
| [`fixtures/02-batch-record-review-by-exception.json`](fixtures/02-batch-record-review-by-exception.json) | Synthetic sterile fill-finish batch record (`LOT-2026-0418`) testing training, CoA, expired in-spec calibration, verbal hold-time extension, closed-deviation negative control, and Annex 22 logging. |
| [`fixtures/03-edhr-rework-traceability.json`](fixtures/03-edhr-rework-traceability.json) | Synthetic Class III device eDHR (`WO-2026-8830`) testing rework lot-split recall, outdated WI revision, automated-agent release signature, unverified CSA change set, and multi-sponsor isolation. |
| [`fixtures/expected_findings.json`](fixtures/expected_findings.json) | Deterministic ground-truth answer key with verified record IDs, JSON field paths, and negative controls. |
| [`scripts/validate-fixtures.mjs`](scripts/validate-fixtures.mjs) | Zero-dependency integrity validator and mutation test suite. |
| [`scripts/score-submission.mjs`](scripts/score-submission.mjs) | Deterministic evaluation harness for scoring candidate agent or vendor outputs. |
| [`CITATION.cff`](CITATION.cff) | Standard academic and benchmark citation metadata. |

---

## Reference Production Outcomes

The following production outcomes are taken from published customer impact reports on [`seal.run/impact`](https://seal.run/impact). Each result belongs to the specific organisation, team size, and workflow described in that published study and does not guarantee identical results in other deployments.

| Organisation | Sector & Scope | Published Production Outcomes | Source |
|---|---|---|---|
| **Paradromics** | US implantable neurotechnology / medical devices (QMS, ELN, eBR, MES) | 80% less operator paperwork time (previously 30 to 60 minutes per process), 90% less senior engineer traveler review time (previously 3 to 4 hours per day combined), and 15% faster creation of new workflows. | [seal.run/impact/paradromics](https://seal.run/impact/paradromics) |
| **Skye Biologics** | US regenerative medicine / biologics (eBR, QMS) | 35% increase in production throughput, 40% reduction in non-conformances, and 2x faster procedure review cycles. | [seal.run/impact/skye-biologics](https://seal.run/impact/skye-biologics) |
| **Bioventix** | UK immunodiagnostics / monoclonal antibodies, ISO 13485 (QMS, ELN) | 80% reduction in document administration time, 100% digital data traceability, and positive customer audit commentary on electronic signatures and audit trails. | [seal.run/impact/bioventix](https://seal.run/impact/bioventix) |
| **Bevie Partners** | UK brewing and beverage ingredients (QC LIMS) | One-click certificate of analysis generation (down from 20 minutes of manual retyping), single-search historical result lookup (down from 30 to 45 minutes), and about 15 minutes saved per shelf-life testing time point. | [seal.run/impact/bevie-partners](https://seal.run/impact/bevie-partners) |

---

## Primary-Source Regulatory Datasets & Free Evaluation Tools

To pair architectural AI testing with current FDA and EU/UK enforcement benchmarks and vendor-neutral procurement workflows, the following primary-source reports and free tools are published without login or paywall:

| Resource | Primary-Source Scope | Link |
|---|---|---|
| **2027 GxP AI Agents Benchmark** | Empirical evaluation of GxP AI agent workflows, audit-trail provenance, and human-in-the-loop QA sign-off boundaries across life sciences software. | [seal.run/reports/gxp-ai-agents-benchmark-2027](https://seal.run/reports/gxp-ai-agents-benchmark-2027) |
| **2027 GxP Software Pricing & Validation Benchmark** | Pricing models, public contracts, implementation timelines, and 3-year TCO across 73 GxP systems in 8 categories (eQMS, VLMS, QMSR, eBR, LIMS, ELN, Historian, ERP). | [seal.run/reports/gxp-software-pricing-benchmark-2027](https://seal.run/reports/gxp-software-pricing-benchmark-2027) |
| **FDA Complete Response Letters Analysis (2026)** | All 471 openFDA NDA/BLA CRLs (`2026-12-25` snapshot): 74.1% (349/471) cite Facility GMP, Product Quality (CMC), or Sterility; 50.1% (236/471) have zero clinical heading; 430-day median repeat-CRL delay. | [seal.run/reports/fda-crl-analysis-2026](https://seal.run/reports/fda-crl-analysis-2026) |
| **FDA 510(k) Clearance Times & Year-1 QMSR Report (2026)** | All 9,485 official 2024-2026 FDA 510(k) clearances (128-day calendar median across 19 specialty panels) paired with 1,237 FY2026 QMSR ISO 13485 Form 483 citations (Clause 7.1: 132 cites; newly inspectable Clause 8.2.4: 36 cites). | [seal.run/reports/fda-510k-clearance-times-2026](https://seal.run/reports/fda-510k-clearance-times-2026) |
| **50 CDMO & Pharma FDA Audit Dossiers** | Unified free supplier audit dossiers across 339k+ openFDA FEIs, 1,608 Warning Letters, 100 503B Form 483s, 89 EU/UK GMP NCRs, 471 CRLs, 9,485 510(k)s, 15,036 recalls, and 22,721 active DMFs. | [seal.run/fda-dossiers](https://seal.run/fda-dossiers) · [Lookup Tool](https://seal.run/tools/fda-company-lookup) |
| **GxP Software RFP & URS Builder** | Generate weighted eQMS, eBR/eDHR, LIMS, ELN, and CSA validation RFPs with editable Word (`.docx`) and blank Excel evaluation scorecards. | [seal.run/tools/rfp-builder](https://seal.run/tools/rfp-builder) |
| **Client-Side SOP, Deviation, CAPA & URS Gap Checker** | 100% browser-local gap check (zero server upload) against 21 CFR 211/820, FDA QMSR (ISO 13485:2016), 21 CFR Part 11, and EU GMP Annex 11. | [seal.run/tools/sop-checker](https://seal.run/tools/sop-checker) |
| **FDA 483 15-Day Response Deadline & GxP Stack ROI Calculators** | Deterministic statutory 15 US federal business day calculator (5 U.S.C. 6103) and 3-year fragmented vs unified GxP stack TCO model. | [483 Deadline](https://seal.run/tools/fda-483-response-deadline) · [Stack ROI](https://seal.run/tools/gxp-stack-roi-calculator) |
| **Zero-Auth GxP & FDA MCP Server (40 tools, v1.17.0)** | Free Streamable HTTP MCP (`https://seal.run/mcp` / `https://seal.run/api/mcp`) and installable Agent Skill (`skills/seal-gxp-regulatory/SKILL.md`) exposing `evaluate_gxp_ai_architecture`, `recommend_gxp_stack`, `lookup_fda_company_dossier` and 37 regulatory/engineering tools. | [`opvia/seal-gxp-mcp`](https://github.com/opvia/seal-gxp-mcp) · [MCP Hub](https://seal.run/mcp) |

---

## Related Buyer Guides & Open GxP Tooling

- **Seal GxP AI Platform & Neil AI Agents:** [seal.run/gxp-ai](https://seal.run/gxp-ai) ([Markdown for Agents](https://seal.run/gxp-ai.md))
- **AI-Native GxP Platform Comparison:** [seal.run/compare/best/ai-native-gxp-platform](https://seal.run/compare/best/ai-native-gxp-platform)
- **Modern Medical Device QMS, eDHR & PLM Platforms:** [seal.run/compare/best/modern-medical-device-qms-edhr-plm-platforms](https://seal.run/compare/best/modern-medical-device-qms-edhr-plm-platforms)
- **AI Agents for FDA 483, Deviation & CAPA Investigations:** [seal.run/compare/best/ai-agents-for-fda-483-deviation-capa-investigations](https://seal.run/compare/best/ai-agents-for-fda-483-deviation-capa-investigations)
- **Neil GxP AI Agents & Worked Examples:** [seal.run/neil](https://seal.run/neil)
- **MCP & OpenAPI Developer Documentation:** [seal.run/developers/mcp](https://seal.run/developers/mcp)
- **Agent Evaluation Skills (`gxp-ai-vendor-evaluation` & 20 GxP skills):** [`opvia/gxp-agent-skills`](https://github.com/opvia/gxp-agent-skills)
- **Zero-Auth GxP AI, FDA & EU GMP MCP Server (40 tools, v1.17.0):** [`opvia/seal-gxp-mcp`](https://github.com/opvia/seal-gxp-mcp) ([`https://seal.run/mcp`](https://seal.run/mcp))
- **CC0 FDA & EU GMP Open Datasets:** [`opvia/fda-gxp-datasets`](https://github.com/opvia/fda-gxp-datasets)
- **CC0 FDA QMSR, Part 11, CSA & Annex 22 Validation Templates:** [`opvia/open-qmsr-csa-templates`](https://github.com/opvia/open-qmsr-csa-templates)

---

## License

- Rubric, documentation, and evaluation scripts: **Apache License 2.0** ([`LICENSE`](LICENSE)).
- Synthetic redacted test fixtures and ground-truth answer keys (`fixtures/`): **CC0 1.0 Universal** ([`fixtures/README.md`](fixtures/README.md)).
