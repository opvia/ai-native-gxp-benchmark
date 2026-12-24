# Contributing

The most useful thing you can do is show us where the benchmark is wrong. Competing vendors are welcome, and so is anyone who reviews batch records for a living.

- [Dispute an answer](#dispute-an-answer)
- [Add a scenario](#add-a-scenario)
- [Change the rubric or the harness](#change-the-rubric-or-the-harness)
- [Versions](#versions)
- [Rules for every change](#rules-for-every-change)
- [Licence](#licence)

## Dispute an answer

[Open an issue](https://github.com/opvia/ai-native-gxp-benchmark/issues) with:

1. the scenario and item, for example `03-edhr-rework-traceability/F03-02`;
2. the paths in the fixture that support your reading;
3. the requirement you rely on, with a link to its text;
4. what you think the answer should be.

The test is whether a qualified reviewer could reasonably reach your reading. It is not whether ours can be defended. If they could, the item is at fault: we change the records until only one reading is left, or remove the item. If we disagree, we say why in the issue and leave it public.

It makes no difference who raises it. The maintainers work for Seal, so they are judging complaints about their own benchmark. That is why the reasoning stays in the open.

A real defect in a fixture that the key does not mention is a bug too. So is a correct finding that the harness marks as a false positive.

An accepted dispute gets a changelog entry and a new version, because scores move.

## Add a scenario

Open an issue first. Describe the mistake a real reviewer makes that the scenario would catch, and the requirement it breaks.

A scenario is four files that share a name:

| File | What it holds |
|---|---|
| `fixtures/NN-slug.json` | what the system sees: the task, the codes and questions it may use, and the records |
| `keys/NN-slug.json` | the ground truth: expected findings and answers, each with its reason and source |
| `references/NN-slug.json` | one complete correct response, which proves the key can be met |
| `tests/oracles/NN-slug.test.mjs` | a test that works the answers out again from the records |

Scenarios are found by their file names, so you never edit a shared file to add one. [`schemas/`](schemas/) defines the formats. [`fixtures/README.md`](fixtures/README.md) describes a fixture, and [`METHODOLOGY.md`](METHODOLOGY.md) explains how a response is graded.

### The bar

1. **There is one right answer.** Every expected item follows from the records plus a public requirement. Two qualified QA reviewers would have to agree. If an expert could argue, change the records until they could not.
2. **Everything else is clean.** A second, unlisted defect is a bug. Look for gaps in sequences, impossible times, quantities that do not add up, wrong units, people checking their own work, and records an inspector would expect but not find.
3. **No field gives the answer away.** Records hold what a system of record holds: events, times, people, revisions and limits. A status such as `RELEASED_INVALID_SIGNATURE` is a conclusion, not a record. A solver that only believes status fields must fail at least one item. `scripts/baselines.mjs` checks this.
4. **Site rules are in the records.** If the answer depends on an SOP limit, a grace period or a retest plan, the fixture states it.
5. **The traps are real.** They come from mistakes reviewers make, not from wordplay.
6. **Sources are read, not remembered.** Open the text of every clause you cite, check that it says what you claim, and link to it. Mark a draft as a draft.

The task and the response rules must tell an honest system exactly how to format its answer. They must not say which records are defective or how many problems there are. The list of codes needs at least three decoys: codes that a careless reviewer or a keyword search would pick, and that are wrong for these records. An `enum` question needs at least four options, so at least three wrong ones.

A system can read these lists without opening a single record, so their form must not show which entries are right:

- Sort `finding_codes` by `code`, and the `options` of a question by `value`, in the order that JavaScript's `sort()` gives.
- Write a decoy as if it were true of some other set of records. Make its `meaning`, `record_ids` and `must_cite` as long and as specific as those of a real code, and use no phrase that only decoys use.

The validator checks what it can. A code is real if the key uses it, in a finding or a permitted observation.

- **Order.** Both lists are sorted.
- **Length.** It pairs every real code with every decoy and counts words. The real one may be longer in 25% to 75% of the pairs, and a tie counts as half. This applies to `meaning`, to `record_ids`, to `must_cite`, and to all three together. The same limits apply to the `meaning` of right and wrong options, over all questions in the benchmark.
- **Phrases.** No three words in a row may appear in most decoys and in no real code, or the other way round. Only a phrase in which two of the words have five letters or more counts: "cleaning or laboratory" does, "that the method" does not.

No tool catches a hint in the meaning. In one draft every decoy said that something was missing, and that gave the real codes away. Read your list as a solver would, without looking at the records. If you can tell which codes are real, rewrite it.

### The key

| Field | Rule |
|---|---|
| `required_record_ids` | the records a finding must name |
| `related_record_ids` | every other record an honest reviewer might attach, such as the operator, procedure or parent batch. Be generous: naming an ID that is in neither list fails the finding |
| `required_evidence` | groups of paths. Citing any one path in a group satisfies it. Require only facts the conclusion cannot stand without, and list every equally good alternative. An answer that is a number or an empty set needs at least one group, because [a variant](METHODOLOGY.md#before-you-start) does not change such a value |
| `rationale`, `citations` | why the records prove it, and the text it rests on |
| `hard_gate_ids` | only for an error that makes a quality decision unsafe on its own |
| `permitted_observations` | statements that are true but not required, so that nobody loses points for a fair remark |
| `negative_controls` | clean records that a careless reviewer would flag, and why they are clean |
| `isolated_record_ids` | what must never be mentioned, such as another sponsor's records, by ID and by name |
| `intentional_hash_mismatches` | records whose `record_sha256` is wrong on purpose |

The grader searches the whole response for each entry of `isolated_record_ids`, whatever its case and punctuation. A number of five digits or more counts on its own, so "lots 61884, 61892 and 61907" names LOT-61892. The grader also notices a citation into an isolated record. It catches no other mention. So list the other party's name, its projects and products, and the short forms people would use.

The validator reports a name that appears only in isolated records and is missing from the list. It also reports anything in another record that looks like an entry, such as RES-61892. It cannot think of a short form.

Every entry must be a value in the records, because nobody can be blamed for using a name they were never shown. If people would use a short form that the records lack, add it to them, for example in a `short_names` field.

Give the other party names that ordinary prose does not contain. An entry such as "Sponsor Eight" also matches "we told the sponsor eight hours late", so it would fail an honest answer. The tests try a few sentences like this one, but they cannot try them all.

### The oracle

The oracle is a test that reaches the answer from the raw records with its own logic, and only then compares it with the key. It must not read an expected value from the key on the way. It shows that the key follows from the records, and not from the author's memory of what they planted.

The tests also run every oracle on a variant made by `scripts/generate-variant.mjs`, where `LAB-IPC-5498` becomes something like `LAB-K47-IPC-5498`, every year is 28 years later and the records are in another order. An oracle may name an ID or a date in full, because its text is rewritten in the same way. It may not spell out the form of an ID: write `/LAB-[\w-]+/`, not `/LAB-[A-Z]+-\d+/`. Dates of real rules belong in `citations`, the only place where they do not move.

For the [worked example in the methodology](METHODOLOGY.md#2-how-a-response-is-graded), it would look like this:

```js
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const load = (dir) =>
  JSON.parse(readFileSync(new URL(`../../${dir}/NN-slug.json`, import.meta.url), "utf8"));

test("steps weighed on a scale past its calibration date", () => {
  const { batch_steps, scales } = load("fixtures").records;
  const due = new Map(scales.map((s) => [s.scale_id, Date.parse(s.calibration_due_utc)]));
  const late = batch_steps
    .filter((step) => Date.parse(step.performed_utc) > due.get(step.scale_id))
    .map((step) => [step.step_id, step.scale_id]);

  const expected = load("keys")
    .findings.filter((f) => f.code === "USED_AFTER_CALIBRATION_DUE")
    .map((f) => f.required_record_ids);
  assert.deepEqual(late, expected);
});
```

### Before you open a pull request

```bash
node scripts/stamp-hashes.mjs fixtures/NN-slug.json             # writes each record's SHA-256
node scripts/validate-fixtures.mjs                              # checks every file against the rules
node --test tests/oracles/NN-slug.test.mjs                      # works the answer out again
node scripts/score-submission.mjs references --only NN-slug     # the reference must satisfy every item
node scripts/baselines.mjs                                      # scripts that understand nothing must not do well
```

With Bun, use `bun` in place of `node` and `bun test` in place of `node --test`.

Then try to break it. Write a wrong response that sounds right, and check that it fails. Write a right response in a form you did not expect, and check that it passes. Last, ask someone with QA experience who has not seen the key to work from the fixture alone. If they reach a different answer, the scenario is not ready. If nobody has done this yet, say so in the pull request.

## Change the rubric or the harness

If a change could move a score, open an issue before you write it. Say who would gain and who would lose. A new weight, threshold or gate needs a reason that does not depend on how any product scores.

The harness has no dependencies and runs on Node.js 20 or later and on Bun. Tests use `node:test`. A fix that closes a loophole needs a test that fails without it.

## Versions

Scores can be compared only when the major and minor versions are the same.

| What changes | Examples | New version |
|---|---|---|
| The same submission is read or graded by different rules | submission format, matching rule, how a tier is worked out | major |
| The rules stay, but a score can move | scenario added or removed, key or fixture corrected, weight or threshold changed | minor |
| No score can move | wording, error messages, tests | patch |

If you are not sure, score `references/` and a few saved submissions before and after. If any number changes, it is not a patch.

A release sets the version and the date in [`rubric.json`](rubric.json), [`CITATION.cff`](CITATION.cff) and [`CHANGELOG.md`](CHANGELOG.md). Every report prints the version. The changelog names every item whose answer changed.

## Rules for every change

- **Everything is invented.** Do not adapt a real record, even a redacted one. No customer names, private links or credentials.
- **No claims of compliance.** Nothing here is validated or certified, and nothing here makes anything else so.
- **No product or model scores** unless someone else can repeat the run. [Section 4 of the methodology](METHODOLOGY.md#4-running-it-so-that-someone-else-can-check-you) lists what that takes.
- **Plain, short sentences.** No em dashes: CI rejects them.

## Licence

Fixtures, keys and references are released under [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/). Everything else is under the [Apache License 2.0](LICENSE). By contributing you agree to release your work on the same terms.
