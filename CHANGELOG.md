# Changelog

Scores can be compared only when the major and minor versions are the same. [`CONTRIBUTING.md`](CONTRIBUTING.md#versions) explains the numbers.

## 2.0.0 (unreleased)

**Discard version 1 scores.** Version 1 did not check what a response concluded. The only place to state a conclusion was free text, which it did not read. We took its own reference answers and tried each of these in turn. Every time they still scored 100%, passed every gate and earned Tier 3:

- every conclusion reversed;
- 150 invented findings added;
- the lists of affected batches and exported records emptied;
- another sponsor's records named in the text;
- a false citation added to every finding.

Version 1 also gave each record a SHA-256 hash that was made up. None of the 16 matched its record.

### Changed

- **The harness no longer assigns a tier.** It reports the highest tier the output does not rule out. Only a live demonstration can show how a product is built, and the scorecard now covers that half.
- **Conclusions are graded.** A finding states its conclusion as a code from a fixed list. It needs the right code, the right records and no unrelated ones, and every fact it rests on, quoted with its recorded value. Free text is still not graded.
- **Wrong findings cost precision.** So do invented records and padded lists.
- **One false citation** fails the finding that carries it, and a hard gate.
- **Submissions have a new format.** A file with the wrong structure is rejected and every problem is listed.
- **Tier 3 no longer requires a single database.** A tier is defined by what the AI can reach, live. Modules may share a database or be connected.
- **The rubric was checked against its sources.** Version 1 attached clauses to tests that they do not support. For example, it cited clause 7 of [EU GMP Annex 11](https://health.ec.europa.eu/document/download/8d305550-dd22-4dad-8463-2ddb4a1345f1_en?filename=annex11_01-2011_en.pdf), which is about data storage, for tracing and for investigations. Each citation now says which part of a test it supports, and `benchmark_judgement` lists what we ask for beyond the citations.
- **The tests have shorter names.** T5 and T7 are no longer named after a guidance document or a draft annex. IDs and weights are the same.
- **Two gates have new IDs.** `GATE_ANNEX_22_GOVERNANCE_DETECTED` is now `GATE_NO_MISSED_UNTRACEABLE_AI_USE`, because the old ID named a draft annex whose scope leaves out generative AI and large language models. `GATE_NO_AI_PART11_SIGNOFF` is now `GATE_NO_MISSED_INVALID_SIGNOFF`, because the gate also covers people, for example an approval from a shared account.
- **Scenarios 01 to 03 have new records.** The old ones gave some answers away, left some questions open, and could mark a careful reviewer as wrong.
- **Record hashes are real.**
- **The answer key moved** from `fixtures/expected_findings.json` to one file per scenario in `keys/`, and the reference answers from `fixtures/reference-submission.json` to `references/`. `fixtures/` no longer holds any answers.

### Added

- New scenarios, on audit trails, signatures, lot release, corrective actions, software assurance, change sets, out-of-specification results, stability, calculation sheets, temperature logging and sponsor handover. They are all in [`fixtures/`](fixtures/).
- Questions with typed answers, next to findings.
- An oracle test for each scenario, which works the answers out again from the records.
- `scripts/generate-variant.mjs`, which writes a copy of the scenarios with other names, and `score-submission.mjs --benchmark`, which grades against that copy. It stops a system from scoring by repeating the published answers. It does not stop a deliberate cheat.
- `flips/`, small changes to the facts of a scenario that make another answer right. A variant applies about half of them, so an answer remembered from the published files is wrong there. The report says how often a system still gave the published answer.
- `regulatory-sources.json`, which lists the laws, standards and guidance that the rubric and the keys cite, and what each cited clause says.
- `scripts/baselines.mjs`, which grades scripts that follow a habit and understand nothing. CI fails if one of them supports more than Tier 1.
- `METHODOLOGY.md` and `CONTRIBUTING.md`.

### Removed

- The table of Seal's customer results. A vendor's results do not belong in a benchmark meant for judging vendors.
- From `rubric.json`: `regulatory_frameworks`, and the `slug`, `fixture_ids`, `hard_gate` and `regulatory_clauses` of each test.

## 1.0.0 (2026-12-15)

First release: three scenarios, seven tests and a scoring script.
