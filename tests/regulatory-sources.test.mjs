import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (name) => JSON.parse(readFileSync(new URL(`../${name}`, import.meta.url), "utf8"));
const { status_values, verified_from_values, sources } = read("regulatory-sources.json");
const clauses = sources.flatMap((source) => source.clauses.map((clause) => ({ ...clause, source })));

const MAX_QUOTE_WORDS = 25;
/** Their publishers do not allow the text to be copied here. */
const NEVER_QUOTED = ["iso-13485-2016", "ispe-gamp-5", "pics-pi-041-1", "usp-905"];

const repeated = (values) => values.filter((value, index) => values.indexOf(value) !== index);
const isDate = (text) => /^\d{4}-\d{2}-\d{2}$/.test(text) && new Date(text).toISOString().startsWith(text);

test("every source says what it is, where it is and how it was checked", () => {
  for (const source of sources) {
    for (const field of ["title", "issuing_body", "legal_weight", "applies_to", "version", "how_verified"]) {
      assert.ok(source[field]?.trim(), `${source.id} has no ${field}`);
    }
    assert.ok(Object.hasOwn(status_values, source.status), `${source.id} has the status ${source.status}`);
    assert.ok(isDate(source.checked_on), `${source.id} was checked on ${source.checked_on}`);
    for (const url of [source.url, source.status_url ?? source.url, ...source.clauses.map((clause) => clause.url ?? source.url)]) {
      assert.equal(new URL(url).protocol, "https:", `${source.id} links to ${url}`);
    }
  }
});

test("every clause says what it requires and how it was checked", () => {
  for (const { citation, paraphrase, verified_from } of clauses) {
    assert.ok(paraphrase?.trim(), `${citation} has no paraphrase`);
    assert.ok(Object.hasOwn(verified_from_values, verified_from), `${citation} was verified from ${verified_from}`);
  }
});

test("no source or citation appears twice", () => {
  assert.deepEqual(repeated(sources.map(({ id }) => id)), []);
  assert.deepEqual(repeated(clauses.map(({ citation }) => citation)), []);
});

test("quotes are short, and come from a text that was read and may be copied", () => {
  for (const { citation, quote, verified_from, source } of clauses) {
    if (NEVER_QUOTED.includes(source.id)) {
      assert.equal(quote, undefined, `${citation} is quoted`);
    } else {
      assert.ok(quote?.trim(), `${citation} has no quote`);
      assert.ok(quote.split(/\s+/).length <= MAX_QUOTE_WORDS, `${citation} has a quote of more than ${MAX_QUOTE_WORDS} words`);
      assert.equal(verified_from, "official_text", `${citation} is quoted, but was not read in the official text`);
    }
  }
});

test("a citation of a draft says that it is one", () => {
  for (const { citation, source } of clauses) {
    if (source.status === "draft") assert.match(citation, /\bdraft\b/, `${citation} is a draft`);
  }
});

test("the rubric cites listed clauses only, and rests no test on a draft", () => {
  const listed = new Map(clauses.map((clause) => [clause.citation, clause.source.status]));
  for (const { id, citations } of read("rubric.json").tests) {
    for (const { source } of citations) {
      assert.ok(listed.has(source), `${id} cites ${source}, which regulatory-sources.json does not list`);
      assert.notEqual(listed.get(source), "draft", `${id} cites the draft ${source}`);
    }
  }
});
