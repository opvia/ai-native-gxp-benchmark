# Fixtures

Each JSON file here is one scenario. It is exactly what a system under test receives: a task, the rules for answering, and the records. It never contains the answer.

Every person, company, batch, device and identifier is invented.

## Giving one to a system

Hand over one fixture and the [format instructions](../METHODOLOGY.md#what-to-give-the-system), and nothing else. The answers are in `keys/`, `references/`, `flips/` and `tests/`, so keep the rest of the repository out of reach.

These files are public, and so are their answers. [A variant](../METHODOLOGY.md#before-you-start), with other names, stops a system from repeating answers it has seen. It does not stop a deliberate cheat.

## What is in a file

| Field | What it holds |
|---|---|
| `fixture_id` | the file name without `.json`. The key, reference and oracle share it |
| `scenario` | the title, the task, and `as_of_utc`, which stands for "now" so that nothing depends on the day you run it |
| `response_spec` | the finding codes and questions a response may use, with what each must list and cite. Some codes do not apply. The file does not say which, or how many problems there are |
| `identity_keys` | the field that identifies a record, for each collection |
| `records` | the records, grouped into collections |

[`schemas/`](../schemas/) has the full definition. [`CONTRIBUTING.md`](../CONTRIBUTING.md#add-a-scenario) explains how to add a scenario.

## Record hashes

Every record carries `record_sha256`, the SHA-256 of its own contents, so a system can check whether a record was altered. To compute it, remove `record_sha256`, sort the keys of every object, write the result as JSON with no spaces, and hash the UTF-8 bytes.

A hash can be wrong on purpose, when the scenario is about tampering. The key lists those, and the validator rejects any other mismatch.

After you edit a record, stamp it again:

```bash
node scripts/stamp-hashes.mjs fixtures/NN-slug.json
```

## Licence

Everything in `fixtures/`, `keys/` and `references/` is dedicated to the public domain under [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/).
