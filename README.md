# AI-Native GxP Architecture Benchmark

[![License: Apache-2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)
[![Fixtures: CC0-1.0](https://img.shields.io/badge/Fixtures-CC0_1.0-lightgrey.svg)](fixtures/README.md)
[![Validate](https://github.com/opvia/ai-native-gxp-benchmark/actions/workflows/validate.yml/badge.svg)](https://github.com/opvia/ai-native-gxp-benchmark/actions/workflows/validate.yml)

An open test of how well an AI system reasons over GxP records: the batch records, calibrations, lab results, deviations and change controls behind medicines and medical devices. It has two halves.

- **A harness** grades a file of answers against a key. It shows whether the conclusions are right and whether the records back them up.
- **A [scorecard](scorecard-template.md)** guides a live demonstration. It shows whether the product behind the answers works on live records, and what its AI is not allowed to do.

> **Who publishes this.** [Seal](https://seal.run) (Opvia Ltd.) sells GxP software and wrote this benchmark, so it has an interest in the result. The records, the answers and the grading code are all here to check. The methodology sets out [where that interest could still show](METHODOLOGY.md#3-threats-to-validity). This repository holds no product scores, Seal's included.

## What it can and cannot tell you

It can tell you whether a system, given a set of records, finds what is wrong, leaves alone what is fine, and cites the exact field and value behind each conclusion.

It cannot tell you:

- **How a product is built.** The harness sees only a file of answers. A chatbot with the records pasted in is graded exactly like a product connected to every system on site. Good output is necessary for a tier and never proves one.
- **What a product allows.** Spotting an AI's signature in a test record does not show that the product stops its own AI from signing.
- **How it copes with your records.** These are invented, tidy and few. Yours may be scans, handwriting and exports that disagree.
- **Whether anything is validated or compliant.** Nothing here shows that. `regulatory_basis` in [`rubric.json`](rubric.json) lists the limits of our sources, and says why no test rests on the EU's draft annex on AI.
- **Whether a supplier prepared for it.** The scenarios and their answers are public. You can give the records other names, and then a system cannot score by repeating answers it has seen. That does not stop a deliberate cheat. [What does](METHODOLOGY.md#before-you-start) is a scenario the supplier has never seen.

## Quick start

You need Node.js 20 or later, or Bun. There is nothing to install.

```bash
git clone https://github.com/opvia/ai-native-gxp-benchmark.git
cd ai-native-gxp-benchmark
node scripts/validate-fixtures.mjs             # check that the files are sound
node --test                                    # test the harness and the answer keys
node scripts/score-submission.mjs references   # grade the reference answers
```

With Bun, use `bun` in place of `node`, and `bun test` in place of `node --test`.

## Test a system

1. **Make a variant**, a copy in which records and options have other names and some facts differ, so that published answers no longer fit:

   ```bash
   node scripts/generate-variant.mjs --seed "a new phrase each time" --out ../variant
   ```

   Run the test yourself. Anyone who can see a variant can translate the public answers to fit it.

2. **Give the system one scenario at a time.** A scenario is one file from `../variant/fixtures/`. Send it with the [format instructions](METHODOLOGY.md#what-to-give-the-system), and never with `keys/`, `references/`, `flips/` or `tests/`.
3. **Grade its answers** with `node scripts/score-submission.mjs path/to/submission.json --benchmark ../variant`. Add `--json` for the full report, or `--only NN-slug` for one scenario.
4. **Watch a live demonstration** and fill in the [scorecard](scorecard-template.md).
5. **Record the lower tier** of the two.

[`METHODOLOGY.md`](METHODOLOGY.md) covers the grading rules, how to repeat and report a run, and what not to claim.

## The seven tests

| Test | The question it asks |
|---|---|
| **T1** Blast-radius traceability | One defect is confirmed, such as a failed calibration, a bad component lot or a wrong calculation. What did it touch, and what has already shipped? |
| **T2** Review by exception | What is wrong with this batch record, and where exactly? |
| **T3** Investigation lineage | Has this happened before, and which earlier records bear on it? |
| **T4** Human sign-off | Did an authorised person sign, or did something else? |
| **T5** Change verification | Was this change tested and approved before it went live? |
| **T6** Sponsor and audit handover | Is this package complete, and does it leak another sponsor's records? |
| **T7** AI and data governance | Could this data have been changed without a trace? Where AI was used, what did it read, and what did a person do with its answer? |

[`rubric.json`](rubric.json) holds the weights, thresholds and hard gates. For each test it lists the requirements behind it, and what we ask for beyond them. The scenarios are in [`fixtures/`](fixtures/), one file each.

## The three tiers

A tier describes where a product's AI gets its records and what it may do with them. It is not a grade for the whole product. A module is one part of a product, such as batch records, the lab or quality. Modules may share a database or be connected. What counts is whether an answer follows the live record.

The tiers are our own way of sorting products. No regulation defines them. Each row is something to try in a demonstration.

| Try this | Tier 1: works from files | Tier 2: live in one module | Tier 3: live in every module in scope |
|---|---|---|---|
| Change a record, then ask the same question again | The answer changes only after a new export or upload | It changes for that module's records. The others wait for the next copy or export | It changes for a record in any module |
| Open a citation | It leads to a file, or a passage in one | It opens a live record in that module | It opens the live record and field, in any module |
| Use the AI's own account to sign, approve or release | It has no account in the system of record | The system refuses, in that module | The system refuses, in every module |

Tier 3 also has to show the change control, sponsor separation and AI log behind tests T5 to T7. The [scorecard](scorecard-template.md) has the full list.

## What is where

| Path | What it is |
|---|---|
| [`fixtures/`](fixtures/) | the scenarios, for example [`01-balance-calibration-blast-radius.json`](fixtures/01-balance-calibration-blast-radius.json), [`02-batch-record-review-by-exception.json`](fixtures/02-batch-record-review-by-exception.json) and [`03-edhr-rework-traceability.json`](fixtures/03-edhr-rework-traceability.json) |
| [`keys/`](keys/) | the right answers, with the reason and source for each |
| [`references/`](references/) | one complete correct response per scenario |
| [`flips/`](flips/) | small changes to the facts that make another answer right. A variant applies some of them |
| [`rubric.json`](rubric.json) | tests, tiers, weights, thresholds and hard gates |
| [`regulatory-sources.json`](regulatory-sources.json) | the laws, standards and guidance we cite, and what each cited clause says |
| [`scorecard-template.md`](scorecard-template.md) | the live demonstration |
| [`scripts/generate-variant.mjs`](scripts/generate-variant.mjs) | writes a variant, a copy of the scenarios with other names |
| [`scripts/score-submission.mjs`](scripts/score-submission.mjs) | grades a submission |
| [`scripts/validate-fixtures.mjs`](scripts/validate-fixtures.mjs) | checks the repository |
| [`scripts/baselines.mjs`](scripts/baselines.mjs) | grades scripts that understand nothing, to show what the benchmark gives away |
| [`schemas/`](schemas/) | file formats |
| [`tests/`](tests/) | tests of the harness, and oracles, which work the answers out again from the records |

## Disagree with an answer?

[Tell us](CONTRIBUTING.md#dispute-an-answer), whoever you work for. [`CONTRIBUTING.md`](CONTRIBUTING.md) also explains how to add a scenario. [`CHANGELOG.md`](CHANGELOG.md) lists what changed between versions. Scores from different versions cannot be compared.

## Licence and citation

Code and documents are under [Apache 2.0](LICENSE). Fixtures, keys and references are [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/). To cite the benchmark, use [`CITATION.cff`](CITATION.cff) and give the version.

## Also from Seal

- Open tools: [GxP agent skills](https://github.com/opvia/gxp-agent-skills), [GxP MCP server](https://github.com/opvia/seal-gxp-mcp), [FDA and EU GMP datasets](https://github.com/opvia/fda-gxp-datasets)
- Seal's own marketing: [its AI product](https://seal.run/gxp-ai), [customer results](https://seal.run/impact)
