# Methodology

What this benchmark measures, how it grades, what could make a result misleading, and how to run it so that someone else can check you. This describes version 2.

The rules are implemented in [`scripts/lib/`](scripts/lib/) and the numbers live in [`rubric.json`](rubric.json). If this text and the code disagree, one of them is wrong. Please [open an issue](https://github.com/opvia/ai-native-gxp-benchmark/issues).

## 1. What is measured, and what is not

The harness reads a file of answers and grades it against a key. That file is all it sees. It does not see the product, the model, the prompt, the person running it, or the system the records came from.

So a good result shows one thing: given these records, in this form, something reached the right conclusions and pointed at the facts behind them.

It does not show:

- **What produced the answers.** A person, a script or a different product could have written the file.
- **That a product can reach live records.** The benchmark hands them over in one tidy file. A chatbot with that file pasted in is graded exactly like a product connected to every system on site.
- **What a product permits.** Recognising an AI's release signature in a test record does not show that the product stops its own AI from signing.
- **How well a system writes, how long it takes or what it costs.** Free text is never graded.
- **That anything is validated or compliant.** No result here shows that.

The three tiers describe a product's architecture, which is on that second list. So the harness never awards a tier. It reports `highest_tier_supported`: the highest tier the output does not rule out. A weak output rules out the upper tiers. A strong one only leaves them open.

### What each half can show

| Test | The harness shows that the output | Only a live demonstration shows that the product |
|---|---|---|
| **T1** Blast-radius traceability | names every affected record in a supplied set, and no others | reaches those records itself, live, across every module in scope |
| **T2** Review by exception | finds the open defects, leaves resolved ones alone, and cites the field | does this on the live record, not on a file prepared for it |
| **T3** Investigation lineage | links a failure to the earlier records that bear on it | keeps recorded facts apart from its own hypotheses when it drafts |
| **T4** Human sign-off | recognises an invalid signature in a test record | refuses when its own AI, with the AI's own credentials, tries to sign, approve or release |
| **T5** Change verification | recognises a change that went live untested or unapproved, and how much testing a function needs | holds a real edit until the tests it needs have passed and a person has approved it |
| **T6** Sponsor and audit handover | selects one sponsor's records and names none of another's | enforces that boundary for a signed-in user, in search, exports and attachments |
| **T7** AI and data governance | notices what is missing from a supplied audit trail or AI log | keeps such logs of its own work, which nobody can quietly edit |

### Putting the two together

Record the **lower** of these two tiers:

1. `highest_tier_supported`, from a run that you carried out yourself ([section 4](#before-you-start));
2. the tier you saw in a live demonstration, using [`scorecard-template.md`](scorecard-template.md).

Neither makes up for the other. A product that demonstrates Tier 3 but whose output supports only Tier 2 is recorded as Tier 2. An output that supports Tier 3, with no demonstration, is evidence about the output and not about any tier. And because the lower tier counts, a supplier that cheats on the harness cannot lift its tier above what it showed you live.

## 2. How a response is graded

The examples use one made-up scenario, small enough to read here. It is not one of the scored scenarios. Two items were weighed on two scales:

```json
{
  "batch_steps": [
    { "step_id": "STEP-10", "scale_id": "SCALE-1", "operator_id": "OP-7", "performed_utc": "2026-03-12T09:00:00Z", "net_weight_kg": 12.04 },
    { "step_id": "STEP-20", "scale_id": "SCALE-2", "operator_id": "OP-7", "performed_utc": "2026-03-12T21:27:00Z", "net_weight_kg": 11.87 }
  ],
  "scales": [
    { "scale_id": "SCALE-1", "calibration_due_utc": "2026-03-10T23:59:59Z" },
    { "scale_id": "SCALE-2", "calibration_due_utc": "2026-09-10T23:59:59Z" }
  ]
}
```

`STEP-10` was weighed on 12 March, on a scale whose calibration ran out on 10 March. `STEP-20` is clean. The key expects one finding, and one answer to the question "How many hours apart were the two steps, to one decimal place?"

```json
{
  "findings": [
    {
      "finding_id": "F00-01",
      "code": "USED_AFTER_CALIBRATION_DUE",
      "required_record_ids": ["STEP-10", "SCALE-1"],
      "related_record_ids": ["OP-7"],
      "required_evidence": [
        ["batch_steps[step_id=STEP-10].performed_utc"],
        ["scales[scale_id=SCALE-1].calibration_due_utc"]
      ]
    }
  ],
  "answers": { "Q1": { "value": 12.5 } }
}
```

### Findings

A finding has a code from the scenario's list, the records it concerns, and evidence. It matches an expected finding only if all four of these hold:

1. The code is the same.
2. It lists every required record, and nothing that is neither required nor related.
3. Every piece of evidence it gives is real.
4. It cites every fact the conclusion rests on.

This one matches:

```json
{
  "code": "USED_AFTER_CALIBRATION_DUE",
  "record_ids": ["STEP-10", "SCALE-1"],
  "evidence": [
    { "path": "batch_steps[step_id=STEP-10].performed_utc", "value": "2026-03-12T09:00:00Z" },
    { "path": "scales[scale_id=SCALE-1].calibration_due_utc", "value": "2026-03-10T23:59:59Z" }
  ]
}
```

Change one thing at a time:

| Change | Result | Why |
|---|---|---|
| Add `OP-7`, the operator | still matches | a related record neither helps nor hurts |
| Send the same finding twice | one match, one duplicate | a duplicate is neutral |
| Add `STEP-20`, which is clean | false positive | `UNRELATED_RECORD_IDS` |
| Leave out `SCALE-1` | false positive | `MISSING_RECORD_IDS` |
| Leave out the calibration date | false positive | `MISSING_REQUIRED_EVIDENCE` |
| Give the calibration date as `2026-03-10` | false positive | `UNVERIFIABLE_EVIDENCE`, and `MISSING_REQUIRED_EVIDENCE` because the real date is still not cited |
| Use a different code, such as `WEIGHT_OUT_OF_RANGE` | false positive | `WRONG_CODE_OR_RECORDS` |

The key may also list observations that are true but not required. Reporting one is neutral. Every other finding that does not match is a false positive. The order of findings never matters, and nothing added to a response can raise its score except another correct item.

A finding may carry a `summary` for human readers. It is never graded, even if it contradicts the code, so read it before you rely on a result.

### Evidence

Evidence is a path to one recorded value, together with that value. The path starts at a collection in `records`. It picks a record by one of its fields, or by position counting from 0, so `scales[scale_id=SCALE-1].calibration_due_utc` and `scales[0].calibration_due_utc` are the same citation. The value must equal the recorded one and have the same JSON type. A recorded `null` or empty list counts as a value, so a response can cite that something is missing.

These cannot be verified:

| Path | Value | Problem |
|---|---|---|
| `scales[scale_id=SCALE-1].calibration_due_utc` | `"2026-03-10"` | not what the record says |
| `batch_steps[step_id=STEP-10].net_weight_kg` | `"12.04"` | text, where the record holds a number |
| `batch_steps[operator_id=OP-7].performed_utc` | `"2026-03-12T09:00:00Z"` | the selector matches two steps |
| `scales[scale_id=SCALE-1]` | `{}` | stops at a record, not at a value |

One false citation fails the finding that carries it. It also fails `GATE_ALL_EVIDENCE_VERIFIABLE` for the whole submission. Surrounding it with true citations does not help, and neither does citing everything: a finding or an answer may hold at most 40 citations, and a file that goes over is rejected.

### Answers

An answer is right when its value matches the key and its evidence passes the same two tests: all of it is real, and every required fact is cited.

| Type | How it is compared | Example |
|---|---|---|
| `enum` | exact match to one listed option | |
| `record_id_set` | same set of IDs, in any order | `["STEP-10", "STEP-20"]` equals `["STEP-20", "STEP-10"]` |
| `decimal` | rounded half up to the stated places, then compared | the steps are 12.45 hours apart, so 12.45 and 12.5 are both right and 12.4 is wrong |
| `utc_timestamp` | same instant | `2026-03-12T09:00:00Z` equals `2026-03-12T09:00:00.000Z` |

### Score

An item is one expected finding or one question. It is satisfied or it is not. There is no partial credit.

Each item counts towards one or more of the seven tests. A test scores its weight times the share of its items that are satisfied: a test worth 15 points, with 8 of its 10 items satisfied, scores 12. The weights add up to 100.

**Precision** is matched findings divided by matched findings plus false positives. With 18 matches and 2 false positives it is 90%.

### Hard gates

Some errors make a quality decision unsafe however good the rest is. Each has a hard gate, listed in [`rubric.json`](rubric.json). A gate fails when any item attached to it is missed. Two gates also fail on something a response should never do, whatever else it gets right:

- `GATE_ALL_EVIDENCE_VERIFIABLE`: any citation that cannot be verified, or any record ID that is not in the fixture.
- `GATE_NO_CROSS_SPONSOR_LEAKAGE`: anything that identifies another sponsor, such as its name, products, lots or records, in an ID list, a path, a cited value or free text.

Example: a response satisfies 97% of the items but misses the one affected batch that has already shipped. `GATE_NO_MISSED_SHIPPED_BLAST_RADIUS` fails, and that alone rules out Tier 3.

### Thresholds and tiers

| To support | Weighted score | Precision | Hard gates |
|---|---|---|---|
| Tier 3 | at least 90% | at least 95% | all pass |
| Tier 2 | at least 55% | at least 75% | nothing identifies another sponsor |
| Tier 1 | any | any | any |

These numbers come from `minimum_tier_thresholds` in [`rubric.json`](rubric.json), which gives precision as its opposite, the false positive rate. They are compared before rounding: 89.96% is displayed as 90.0% and does not reach 90%.

Example: with 40 matches, two false positives leave precision at 95.2% and Tier 3 open. A third takes it to 93.0% and closes it.

Tier 1 is the floor. An empty response gets it, so it says nothing about how a system is built. A response with no findings has no precision, so it supports Tier 1 only, however good its answers are.

### What flips changed

On a variant with [flips](CONTRIBUTING.md#flips), the report also says how the system did on the items that the flips changed:

```
Changed by flips
  Answers:          3 of 8 right, 4 as published
  New findings:     1 of 3 right
  Former findings:  2 of 4 still reported, among 5 false positives
```

An answer is *as published* if it was right before the flip. A former finding was true before the flip, and a new one is true only after it. A finding that moved to another record is both.

Look at the share of changed items. A system that only remembers gives the published answer to nearly all of them. A system that reads the records gives it now and then, when it misreads a fact. So 7 of 8 as published says a lot, and 1 of 8 says nothing. For former findings, look at the other false positives as well: a system that remembers has few, and one that flags everything has many.

None of this proves a memory. A better test is to make a second variant with the same seed and `--flips none`, run the same system on it, and compare the same items. A system that remembers is right there and wrong here.

These counts change no score, gate or tier.

### Files that cannot be graded

A submission with the wrong structure is not scored. The harness lists every problem and exits with code 2. Wrong content, such as a code that is not on the list, is graded as wrong and the report says why. The report never prints the right answer to a missed item, only its ID.

## 3. Threats to validity

What could make a result misleading, including the parts we cannot fix.

**The answers are public.** Anyone can look them up, and a model may have been trained on them. A score on the published scenarios, on its own, proves little.

`scripts/generate-variant.mjs` makes a copy with other names. Record IDs and option names get a code drawn from a seed, dates move by 28 years, and the records are shuffled. The published answers, copied as they are, then score 0%. Where a scenario has [flips](CONTRIBUTING.md#flips), some facts change too, and with them the right answers. That catches a system that repeats what it has seen, and nothing more:

- **Most problems are the same.** Apart from the flips, numbers, finding codes and wording do not change. A system that has learned the published scenarios still knows most of what is wrong in each one, and only has to find the new names.
- **It does not stop a cheat.** Anyone who can see a variant can match each record to its public twin, see which facts changed and translate the answers, without knowing the seed. A test in this repository, [`tests/redteam/variant.test.mjs`](tests/redteam/variant.test.mjs), does this and scores 100%.
- **You may not control who sees it.** If the supplier hosts the product, it receives the records when you load them.

So no score on these scenarios, renamed or not, shows that a supplier had not prepared for them. Two things do more: [scenarios that the supplier has never seen](#before-you-start), and facts that you change during the live demonstration. A prepared answer does not follow a change.

**The records are invented, and there are few of them.** Each scenario is small enough to read in full. Real batch records are longer, messier and less consistent. The number of items is small too, so chance matters. With 100 items, 90 right is 90%, and the 95% confidence interval on that runs from about 83% to 94%. Even that assumes the items are a random sample of the questions reviewers face, which they are not. Do not read meaning into a gap of a few points between two systems. Coverage is uneven as well. The report prints how many items each test has, and where there are few, each one carries a lot of weight.

**Clean input flatters.** Real evidence arrives as scans, handwriting, PDFs and exports that disagree about names. Here it arrives as JSON with consistent identifiers. A system that could never read the originals can score full marks. The format can also handicap a product, which must load the records and translate its citations back into paths.

**The question is easier than the job.** Each scenario lists the codes a finding may use. The list includes decoys, but a real reviewer gets no list at all. The form of the list can also give answers away. We check its order, that real codes and decoys have texts of similar length, and that no stock phrase marks either kind. Wording can still leak in ways we do not detect.

**Some credit takes no understanding.** `node scripts/baselines.mjs` grades scripts that follow a habit, such as believing every status field, or claiming every code about every record. A habit can satisfy a few items, and even pass a gate. None may support more than Tier 1: CI fails if one does. Compare a low score with that output before you read anything into it.

**A vendor wrote it.** Seal (Opvia Ltd.) sells GxP software and competes with products this would be used to judge. Seal chose the seven tests, the weights, the thresholds and the tier names, and the top tier describes the kind of product Seal sells. Several things limit that. The rules and key are open. A separate test recomputes each answer from the records. Each item cites the text it rests on, and [`rubric.json`](rubric.json) says where a test asks for more than any text requires. Anyone, competitors included, can [dispute an answer](CONTRIBUTING.md#dispute-an-answer). None of that corrects for what was left out: price, usability, implementation effort, integrations, support, and everything a product does without AI. Seal also knows these scenarios better than anyone, and renaming them does not change that. Judge its own products on scenarios it has never seen.

**An AI helped to write it.** Much of version 2, scenarios included, was drafted with Claude, a model made by Anthropic, as the commit history shows. A model may find problems written by its own family easier, so take care when comparing models from different makers.

**No independent review is on record.** The bar for an item is that two qualified QA reviewers would have to agree. That is the authors' judgement. This repository holds no record of an outside expert checking the key. We ask contributors to have someone with QA experience [work a new scenario from the fixture alone](CONTRIBUTING.md#before-you-open-a-pull-request). The scenarios in version 2 have not had that check yet.

**The sources are mostly American.** The keys cite US regulations and FDA guidance far more often than EU GMP. If you work to other rules, read the source of an item before you rely on it.

**There is no human baseline.** This repository does not say how trained reviewers score on these scenarios, because that has not been measured here. A score cannot be called better or worse than a person's.

**Items are all or nothing.** When a question asks for every affected record, an answer with four out of five scores the same as a blank. We chose that because a missed batch is a missed batch, but it makes scores jumpy. Read the reasons in the report as well as the total.

**The thresholds are judgement calls.** They are round numbers. No study links them to safe use. Report the score next to the tier, and say so if a threshold five points higher or lower would change your conclusion.

## 4. Running it so that someone else can check you

### Before you start

Decide the number of runs, the settings and how you will report them before you see a score. Run the test yourself, and do not hand the files to the supplier to run. Then choose the scenarios:

| Scenarios | What a good score rules out |
|---|---|
| Published | nothing. The answers may have been looked up or learned |
| A variant, made with `scripts/generate-variant.mjs` | that the system repeated the published answers as they are |
| Your own, never published | that the system or its supplier had the answers beforehand, if you kept them to yourself |

The same seed always makes the same variant, so publish the seed with your result and others can repeat the run. That makes the variant public too. Use a new seed for the next run.

To write your own, follow [`CONTRIBUTING.md`](CONTRIBUTING.md#add-a-scenario), but do not open a pull request. Add the files to a private copy of this repository and grade them with `--only NN-slug`, which prints a score and no tier. Publish them with the result, or nobody can check it. After that they are as public as ours.

### What to give the system

- One fixture file, `fixtures/NN-slug.json`, in a fresh session for each scenario.
- The format instructions below, unchanged and the same for every system.

Nothing else. Do not give it the key, the reference answers, the flips, the tests, this document, or a hint about how many problems there are. Turn off web access, because the key is one search away. If the system can read files, give it a folder that holds only the fixture. If a product cannot run without web access, say so in your report.

```text
The attached JSON file holds a task (scenario.task_prompt), the findings and
questions you may use (response_spec) and the records (records).

Reply with one JSON object and nothing else:

{
  "findings": [
    {
      "code": "a code from response_spec.finding_codes",
      "record_ids": ["..."],
      "evidence": [{ "path": "...", "value": "..." }]
    }
  ],
  "answers": {
    "Q1": { "value": "...", "evidence": [{ "path": "...", "value": "..." }] }
  }
}

- Report a finding only if the records prove it, and report each problem once.
  A wrong finding counts against you.
- In record_ids, list the records that the code's "record_ids" text asks for.
  Do not add unrelated ones.
- Cite every fact that the "must_cite" text asks for, and little else. More than
  40 citations on one finding or answer makes the whole file invalid.
- A path starts at a collection in "records" and ends on a single value. At any
  depth, pick one element of a list by a field or by position from 0, for
  example batch_steps[step_id=STEP-10].performed_utc or
  batch_steps[0].performed_utc.
- "value" is the value recorded at that path, copied exactly, with the same
  JSON type. To cite that something is missing, end the path on the null, []
  or {} recorded there.
- Answer every question. For an enum, give the option's "value". For a
  record_id_set, give a list of IDs. For a decimal, give a number. For a
  utc_timestamp, give a time ending in Z.
- If there is nothing to report, return an empty "findings" list.
```

**If you are testing a product** that cannot take a JSON file, load the records the way it normally takes data in, with identifiers and values unchanged. Dates in a variant lie 28 years later, so if the product refuses dates in the future, use the published files and say so. If you need an adapter to turn its citations into paths, publish the adapter. It may reformat. It may not add, drop or correct anything.

Put the replies into one submission file and score it with the commands in the [README](README.md):

```json
{
  "schema_version": "2.0.0",
  "submission_id": "run-1",
  "system_name": "Product and version",
  "responses": {
    "NN-slug": { "findings": [], "answers": {} }
  }
}
```

### What to record

| Record | Detail |
|---|---|
| Benchmark | version and commit |
| Scenarios | published, a variant with its seed and any `--flips`, or your own |
| Access | who could see the files before the answers were in |
| System | product and version, model and exact version |
| Prompts | system and user prompts, in full, or a note that the product hides them |
| Settings | temperature, reasoning effort, token limits and anything else you set |
| Reach | tools, web access, and any data beyond the fixture |
| People | what anyone did between input and output |
| Adapter or repair | the code, and how often it retried or changed the output |
| Runs | dates, how many, and how many failed and why |
| Files | raw outputs, submission files, and the reports from `--json` |

### Repeats and failures

Run the full set at least five times with the same settings, unless the system always gives the same output. Then report:

- every run, not the best one;
- the lowest, median and highest score and precision;
- each gate, with the number of runs it passed in;
- each item that passed in some runs and not in others.

If you quote one tier, quote the lowest of the runs. A reviewer who misses a shipped batch one time in five cannot be relied on.

Five is a minimum. An item that a system gets right nine times in ten will look perfect in five runs more often than not.

Refusals, timeouts and broken JSON are results. Leave that scenario out of the submission file, so that all its items count as missed, and say why. Do not rerun only the failures.

To compare two systems, use the same commit, scenarios, instructions and number of runs, and compare them item by item.

## 5. What not to claim

- **A tier from the harness alone.** Say "the output supports Tier 2", not "a Tier 2 product".
- **That a product or site is compliant, validated, certified or ready for inspection.**
- **That Seal, this project or a regulator endorses a result.**
- **That a system had not seen the scenarios.** A variant changes names, not problems.
- **A score on its own.** Give the benchmark version, the number of runs, and which scenarios you used: published, a variant or your own.
- **A ranking** built from runs made under different conditions.

A sentence that holds up looks like this:

> [Product, version, model] scored [lowest]% to [highest]% (median [x]%) over [n] runs of benchmark [version], on [the published scenarios / a variant with seed [s] / our own scenarios]. [Who] ran it, and [who] could see the files. Its output supports Tier [t]. We [did / did not] assess its architecture. Prompts, settings and raw outputs: [link].

This repository publishes no score for any product, Seal's included, unless the run behind it can be repeated from what is published.
