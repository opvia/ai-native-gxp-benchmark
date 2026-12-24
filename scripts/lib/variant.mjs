import { createHash } from "node:crypto";
import { hashRecord } from "./canonical.mjs";
import { resolvePath } from "./paths.mjs";
import { stringsIn } from "./text.mjs";
import { isLeaf } from "./values.mjs";

/**
 * Every date moves by 28 years (1461 weeks), because the calendar repeats after exactly that long.
 * Weekdays, month ends, leap days and public holidays keep their place, so "three working days" and
 * "at 12 months" still give the same answer, and only the year changes in a text. This stops being
 * true at 2100, which is not a leap year.
 */
const YEARS_LATER = 28;
const CALENDAR_BREAKS_IN = 2100;

const YEAR = new RegExp(
  [
    /(?<![A-Za-z0-9]|\d\.)(?:19|20)\d\d(?![A-Za-z0-9]|\.\d)/, // on its own: 2026-10-12, DEV-2026-0588, "9 November 2026"
    /(?<=[A-Z]|[A-Z0-9]-)\d\d(?=-[A-Z]?\d{3}|Q[1-4])/, // two digits before a serial number or a quarter: B26-0411, 26Q4
    /(?<=[A-Z]-)\d\d(?=(?:0[1-9]|1[0-2])(?:\d\d)?(?!\d))/, // two digits before a month: SN-260901, CS-2611
  ].map(({ source }) => source).join("|"),
  "g"
);

/** Capitals, then parts joined by hyphens, with a digit somewhere (EBR-2026-0381, CH2-85), but no time zone or standard. */
const LOOKS_LIKE_AN_ID = /^(?!(?:UTC|GMT|ISO|IEC|SHA)-)(?=.*\d)[A-Z][A-Z0-9]*(?:-[A-Za-z0-9]+)+$/;

const SHA_256 = /^[0-9a-f]{64}$/;
const MARK_LETTERS = "BCDFGHJKLMNPQRSTVWXZ"; // no vowels, so a mark never spells a word

/**
 * A copy of a sound benchmark that poses the same problems with other IDs, years, option names and
 * record order. The same seed always gives the same copy.
 *
 * What gets another name is decided from the fixture alone. Using the key for that would show a
 * reader of the variant which records matter.
 */
export function makeVariant({ rubric, schemas, scenarios }, seed) {
  return {
    rubric: { ...rubric, version: `${rubric.version}+variant` },
    schemas,
    scenarios: mapValues(scenarios, (scenario, id) => varyScenario(scenario, randomNumbers(seed, id))),
  };
}

function varyScenario({ fixture, key, reference }, random) {
  const mark = `${MARK_LETTERS[random(MARK_LETTERS.length)]}${10 + random(90)}`;
  const rewriteText = textRewriter(fixture, mark);
  const contents = hashedContents(fixture);
  const newHashes = new Map();
  const newHash = (hash) => {
    if (!newHashes.has(hash)) newHashes.set(hash, hashRecord(rewrite(contents.get(hash))));
    return newHashes.get(hash);
  };
  const rewrite = (value) => mapStrings(value, (text) => (contents.has(text) ? newHash(text) : rewriteText(text)));

  const order = mapValues(fixture.records, (entries) => reorder([...entries.keys()], random));
  const collections = reorder(Object.keys(fixture.records), random);
  const records = Object.fromEntries(
    collections.map((name) => [name, order[name].map((index) => rewrite(fixture.records[name][index]))])
  );
  const rewritePath = (path) =>
    rewriteText(path).replace(/^(\w+)\[(\d+)\]/, (_, name, index) => `${name}[${order[name].indexOf(Number(index))}]`);
  const cite = ({ path }) => ({ path: rewritePath(path), value: resolvePath(records, rewritePath(path)).value });

  // Options get other names as well. Otherwise a stored answer sheet would still make every choice right.
  const markOption = (value) => `${value}_${mark}`;
  const { finding_codes: codes, questions } = fixture.response_spec;
  const choices = new Set(questions.filter((question) => question.type === "enum").map((question) => question.id));
  const rewriteAnswer = (questionId, value) => (choices.has(questionId) ? markOption(value) : rewrite(value));

  const rewriteItem = (item) => ({
    ...rewrite(item),
    required_evidence: item.required_evidence.map((group) => group.map(rewritePath)),
    citations: item.citations, // what the law says, and when it was published, stays as it is
  });
  return {
    fixture: {
      ...rewrite({ ...fixture, records: {} }),
      response_spec: {
        finding_codes: sortedBy("code", rewrite(codes)),
        questions: questions.map((question) => ({
          ...rewrite(question),
          ...(question.options && {
            options: sortedBy("value", question.options.map((option) => ({ ...rewrite(option), value: markOption(option.value) }))),
          }),
        })),
      },
      identity_keys: Object.fromEntries(collections.map((name) => [name, fixture.identity_keys[name]])),
      records,
    },
    key: {
      ...rewrite(key),
      findings: key.findings.map(rewriteItem),
      answers: mapValues(key.answers, (answer, id) => ({ ...rewriteItem(answer), value: rewriteAnswer(id, answer.value) })),
    },
    reference: {
      ...reference,
      response: {
        findings: reference.response.findings.map((finding) => ({ ...rewrite(finding), evidence: finding.evidence.map(cite) })),
        answers: mapValues(reference.response.answers, (answer, id) => ({
          value: rewriteAnswer(id, answer.value),
          evidence: answer.evidence.map(cite),
        })),
      },
    },
  };
}

/** Returns a function that moves the years in a text and puts the mark after the first part of every ID. */
function textRewriter({ scenario, identity_keys: identityKeys, records }, mark) {
  const dates = [...stringsIn({ scenario, records })].flatMap(({ text }) => text.match(/(?<!\d)\d{4}(?=-\d\d-\d\d)/g) ?? []);
  const first = Math.min(...dates.map(Number));
  const last = Math.max(...dates.map(Number));
  if (last + YEARS_LATER >= CALENDAR_BREAKS_IN) throw new Error(`Dates in ${last} are too late to move by ${YEARS_LATER} years`);
  const moveYears = (text) =>
    text.replace(YEAR, (digits) => {
      const year = digits.length === 4 ? Number(digits) : 2000 + Number(digits);
      return year < first || year > last ? digits : String(year + YEARS_LATER).slice(-digits.length);
    });

  const identities = Object.entries(records).flatMap(([name, entries]) => entries.map((record) => record[identityKeys[name]]));
  const nested = [...stringsIn(records)].map(({ text }) => text).filter((text) => LOOKS_LIKE_AN_ID.test(text));
  const ids = [...new Set([...identities, ...nested].map(moveYears))].sort((a, b) => b.length - a.length); // the longest match wins
  const escaped = ids.map((id) => id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const anyId = new RegExp(`(?<![A-Za-z0-9])(?:${escaped.join("|")})(?![A-Za-z0-9])`, "g");
  const markIds = (text) =>
    text.replace(anyId, (id) => {
      const [start, separator] = /^[A-Za-z0-9]*([^A-Za-z0-9]?)/.exec(id);
      return `${start}${mark}${separator}${markIds(id.slice(start.length))}`; // the rest may hold another ID
    });
  return (text) => markIds(moveYears(text));
}

/**
 * The content behind each SHA-256 in the records: a record as it is now, or as it was before a change.
 * A change log names the record, the old value and the new one, so an earlier version is found by
 * swapping one value for another from a row that names the record and holds both. A hash that belongs
 * to nothing here, such as the checksum of a file, is left out and stays as it is.
 */
function hashedContents({ identity_keys: identityKeys, records }) {
  const rows = Object.entries(records).flatMap(([name, entries]) =>
    entries.map(({ record_sha256: _own, ...content }) => ({ identity: content[identityKeys[name]], content }))
  );
  const contents = new Map(rows.map(({ content }) => [hashRecord(content), content]));
  const unexplained = new Set([...stringsIn(records)].map(({ text }) => text).filter((text) => SHA_256.test(text) && !contents.has(text)));

  const versions = [...rows];
  for (const { identity, content } of versions) { // also visits the versions found on the way, so changes can be undone in turn
    if (unexplained.size === 0) break;
    for (const row of rows) {
      const told = leavesOf(row.content).map(({ value }) => value);
      if (row.identity === identity || !told.includes(identity)) continue;
      for (const { place, value } of leavesOf(content)) {
        for (const earlier of told.includes(value) ? told : []) {
          const version = withLeaf(content, place, earlier);
          if (!unexplained.delete(hashRecord(version))) continue;
          contents.set(hashRecord(version), version);
          versions.push({ identity, content: version });
        }
      }
    }
  }
  return contents;
}

const leavesOf = (value, place = []) =>
  isLeaf(value) ? [{ place, value }] : Object.entries(value).flatMap(([name, child]) => leavesOf(child, [...place, name]));

function withLeaf(content, place, value) {
  const copy = structuredClone(content);
  const parent = place.slice(0, -1).reduce((node, name) => node[name], copy);
  parent[place.at(-1)] = value;
  return copy;
}

/** Numbers that depend only on the seed and the scenario, so every runtime makes the same variant. */
function randomNumbers(seed, scenarioId) {
  let drawn = 0;
  return (limit) => {
    const digest = createHash("sha256").update(JSON.stringify([seed, scenarioId, drawn])).digest();
    drawn += 1;
    return digest.readUIntBE(0, 6) % limit;
  };
}

/** Another order, in which nothing keeps its place unless it is alone (Sattolo's shuffle). */
function reorder(items, random) {
  const order = [...items];
  for (let last = order.length - 1; last > 0; last -= 1) {
    const other = random(last);
    [order[last], order[other]] = [order[other], order[last]];
  }
  return order;
}

const sortedBy = (name, items) => [...items].sort((a, b) => (a[name] < b[name] ? -1 : 1));

const mapValues = (object, change) =>
  Object.fromEntries(Object.entries(object).map(([name, value]) => [name, change(value, name)]));

/** A copy of a JSON value with every string changed, except property names. */
function mapStrings(value, change) {
  if (typeof value === "string") return change(value);
  if (Array.isArray(value)) return value.map((item) => mapStrings(item, change));
  if (value !== null && typeof value === "object") return mapValues(value, (child) => mapStrings(child, change));
  return value;
}
