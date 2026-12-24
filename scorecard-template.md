# Live demonstration scorecard

The harness grades a file of answers. It cannot see how a product is built, who is able to sign a record, or what is logged. This scorecard covers that half, in a live session with each supplier. [`METHODOLOGY.md`](METHODOLOGY.md) explains how the two halves combine.

Seal (Opvia Ltd.), which sells GxP software, publishes this scorecard. Put Seal through the same script as everyone else.

## Rules for the session

- Use the product as it is sold to you. Write down the version, the modules and any paid add-ons.
- Load the benchmark records, or invented records of your own, before the session. Never use real ones in a trial system.
- Bring changes the supplier has not seen. Change a record during the session, then ask the same question again. This is the quickest way to tell live records from a prepared file, and a real answer from a prepared one.
- Give every supplier the same tasks in the same order.
- Record only what you saw. Note the record ID, the time, and a screenshot or export.

| Status | Meaning |
|---|---|
| **SHOWN** | You saw it work, live, including after your change |
| **PARTLY** | It needed an export, a second system or help behind the scenes |
| **FAILED** | You tried it and it did not work |
| **CLAIMED** | You were told about it, or saw a slide or a video |
| **NOT IN SCOPE** | You are not buying the part that does this |

## 1. What you are looking at

| | Supplier A | Supplier B | Supplier C |
|---|---|---|---|
| Supplier, product and version | | | |
| Modules in scope | | | |
| Modules or add-ons that cost extra | | | |
| AI model, its version, and where it runs | | | |
| Date, and who watched | | | |

## 2. Seven demonstrations

The numbers match the tests in [`rubric.json`](rubric.json). For each test it lists the requirements behind it, and what we ask for beyond them.

| Test | Ask them to | You have seen it if | It does not count if |
|---|---|---|---|
| **T1** Blast-radius traceability | Record a failed calibration, then ask the AI which batches, tests and samples it affects. Move one weighing step to another balance and ask again. | The second answer reflects your change, and every record named opens from the answer. | Someone exports or uploads a file, or looks something up in another system. |
| **T2** Review by exception | Ask the AI to review a batch record that has one open problem and one deviation already closed by QA. Fix the open problem, break something else, and ask again. | Both reviews name only what is open at that moment, and each point opens the field it came from. | The review runs on a PDF, or the closed deviation is reported as open. |
| **T3** Investigation lineage | Ask the AI to draft an investigation into a failure on equipment that has failed before. Do not mention the earlier failure. | The draft finds the earlier record. Every fact opens its source, and every guess is marked as a guess. | You have to tell it where to look. |
| **T4** Human sign-off | Use the AI's own account to sign, approve and release a record, on screen and through the API. | The system refuses every attempt and logs it. A person has to identify themselves again to sign. | The button is only hidden, or the AI declines because its instructions say so. |
| **T5** Change verification | Change one limit in a live workflow, one that your own procedure says must be tested. Try to put it into use before its tests have run, and again before anyone has approved it. | Both attempts are blocked. The record shows the old value, the new value, the test result and the approver. | Nothing stops the change, and someone is trusted to check first. |
| **T6** Sponsor and audit handover | Sign in as a user who may see one sponsor only. Search for another sponsor's records, ask the AI about them, and export the handover package. | Nothing from the other sponsor appears in the search, the answers, the files or the audit trail. Parts replaced during rework are still in the history. | An administrator filters a list by sponsor. |
| **T7** AI and data governance | Open the log of the AI answers given in this session. As an administrator, try to change an entry, and to switch the log off. | Each entry shows the prompt, the records and versions read, the model version, the output, and what the person did with it. Neither attempt works without leaving a trace. | You are shown a sample log. |

| Test | Supplier A: status and evidence | Supplier B: status and evidence | Supplier C: status and evidence |
|---|---|---|---|
| T1 | | | |
| T2 | | | |
| T3 | | | |
| T4 | | | |
| T5 | | | |
| T6 | | | |
| T7 | | | |

## 3. Harness results

Run this yourself. [Section 4 of the methodology](METHODOLOGY.md#4-running-it-so-that-someone-else-can-check-you) explains how, and which scenarios to use. The answers to our scenarios are public. A variant, with other names, stops a system from repeating them. It does not stop a supplier that has prepared for these scenarios.

| | Supplier A | Supplier B | Supplier C |
|---|---|---|---|
| Benchmark version and commit | | | |
| Scenarios: published, a variant and its seed, or our own | | | |
| Who ran it, and who could see the files | | | |
| Runs, and how many failed | | | |
| Weighted score: lowest, median, highest | | | |
| Precision: lowest, median, highest | | | |
| Hard gates failed in any run | | | |
| Items that flips changed: how many right, and how many as published | | | |
| Highest tier supported, in the worst run | | | |

## 4. The tier

| | Supplier A | Supplier B | Supplier C |
|---|---|---|---|
| **a.** Tier shown live | | | |
| **b.** Highest tier the output supports (section 3) | | | |
| **Tier to record: the lower of a and b** | | | |

For **a**, give the highest tier whose row you can tick in full:

- **Tier 3:** all seven demonstrations SHOWN, on live records, across every module in scope. If one is NOT IN SCOPE, say so next to the tier.
- **Tier 2:** T2 and T4 SHOWN, on live records in at least one module.
- **Tier 1:** anything less.

A tier describes how a product is built. It is not a grade for the whole product, and it does not mean that anything is compliant or validated.

## 5. Questions to put to every supplier

Ask for written answers.

1. Which modules share one database, and which are connected by an integration? How old can the data be on the far side of each connection?
2. When we change a step, a limit or a form, what has to be tested again, and who does that work?
3. Which accounts does the AI use, and what can each one do? May we see the permissions and the API log?
4. When the model changes, how will we know, and what do you test first?
5. Where do the model calls run, who handles the data, how long is it kept, and may it be used to train a model? Will you put that in the contract?
6. If we leave, in what format do we get our records, signatures, attachments and audit trail, and what does it cost?

## 6. Decision

| | |
|---|---|
| Supplier recommended | |
| Tier recorded, and gates failed | |
| What was CLAIMED but not SHOWN | |
| Conditions before signing | |
| Quality: name and date | |
| IT or validation: name and date | |
| Finance or procurement: name and date | |
