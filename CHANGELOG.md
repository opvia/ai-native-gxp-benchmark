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
- **Record hashes are real.**
- **The answer key moved** from `fixtures/expected_findings.json` to one file per scenario in `keys/`, and the reference answers from `fixtures/reference-submission.json` to `references/`. `fixtures/` no longer holds any answers.

### Added

- Questions with typed answers, next to findings.
- An oracle test for each scenario, which works the answers out again from the records.
- `METHODOLOGY.md` and `CONTRIBUTING.md`.

### Removed

- The table of Seal's customer results. A vendor's results do not belong in a benchmark meant for judging vendors.

## 1.0.0 (2026-12-15)

First release: three scenarios, seven tests and a scoring script.
