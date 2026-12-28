import { createHash } from "node:crypto";
import { applyFlips, changedItems } from "./flips.mjs";
import { copyWithNewHashes, versionsByHash } from "./hashes.mjs";
import { mapValues } from "./map.mjs";
import { resolvePath } from "./paths.mjs";
import { stringsIn } from "./text.mjs";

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
const REVISION = /-R\d+$/;

const MARK_LETTERS = "BCDFGHJKLMNPQRSTVWXZ"; // no vowels, so a mark never spells a word

/**
 * A copy of a sound benchmark with other IDs, years, option names and record order. In scenarios that
 * have flips, some facts and answers differ as well. The same seed always gives the same copy.
 *
 * `flipIds` chooses the flips. Without it the seed does, and each flip has an even chance. Only the
 * key of the variant tells which were used.
 *
 * What gets another name is decided from the fixture alone. Using the key for that would show a
 * reader of the variant which records matter.
 */
export function makeVariant({ rubric, registry, schemas, scenarios }, seed, flipIds) {
  const known = Object.values(scenarios).flatMap((scenario) => flipsOf(scenario));
  const unknown = (flipIds ?? []).filter((id) => !known.includes(id));
  if (unknown.length > 0) throw new Error(`Unknown flip ${unknown.join(", ")}. Known: ${known.join(", ") || "none"}`);

  const vary = (scenario, id) => {
    const random = randomNumbers(seed, id);
    const drawn = flipsOf(scenario).filter(() => random(2) === 1); // always drawn, so that one seed always gives the same marks
    const applied = flipIds ? flipsOf(scenario).filter((flipId) => flipIds.includes(flipId)) : drawn;
    const flipped = applyFlips(scenario, applied);
    const key = { ...flipped.key, applied_flips: applied, before_flips: beforeFlips(scenario, flipped) };
    return varyScenario({ ...flipped, key }, random);
  };
  return { rubric: { ...rubric, version: `${rubric.version}+variant` }, registry, schemas, scenarios: mapValues(scenarios, vary) };
}

const flipsOf = ({ flips }) => (flips?.flips ?? []).map((flip) => flip.flip_id);

/**
 * What the published key says about each item that the flips changed. Null stands for a finding of which it says
 * nothing that still makes sense: the finding is new, or the records it was about are gone. A finding that is gone
 * together with its records is left out, because nobody can be wrong about it.
 */
function beforeFlips({ fixture, key: published }, flipped) {
  const values = new Set([...stringsIn(flipped.fixture.records)].map(({ text }) => text));
  const conclusions = new Map(
    published.findings
      .filter((finding) => finding.required_record_ids.every((id) => values.has(id)))
      .map(({ finding_id: id, code, required_record_ids, related_record_ids }) => [id, { code, required_record_ids, related_record_ids }])
  );
  const current = new Set(flipped.key.findings.map((finding) => finding.finding_id));
  const changed = changedItems(fixture, published, flipped.key);
  const findings = changed.findings.filter((id) => conclusions.has(id) || current.has(id));
  return {
    findings: Object.fromEntries(findings.map((id) => [id, conclusions.get(id) ?? null])),
    answers: Object.fromEntries(changed.answers.map((id) => [id, published.answers[id].value])),
  };
}

function varyScenario({ fixture, key, reference }, random) {
  const mark = `${MARK_LETTERS[random(MARK_LETTERS.length)]}${10 + random(90)}`;
  const rewriteText = textRewriter(fixture, mark);
  const rewrite = copyWithNewHashes(fixture, versionsByHash(fixture), rewriteText);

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
      before_flips: {
        findings: rewrite(key.before_flips.findings),
        answers: mapValues(key.before_flips.answers, (value, id) => rewriteAnswer(id, value)),
      },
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
  const documents = [...identities, ...nested].map((id) => id.replace(REVISION, "")); // a text may name SOP-7-R2 as SOP-7
  const ids = [...new Set([...identities, ...nested, ...documents].map(moveYears))].sort((a, b) => b.length - a.length); // the longest match wins
  const escaped = ids.map((id) => id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const anyId = new RegExp(`(?<![A-Za-z0-9])(?:${escaped.join("|")})(?![A-Za-z0-9])`, "g");
  const markIds = (text) =>
    text.replace(anyId, (id) => {
      const [start, separator] = /^[A-Za-z0-9]*([^A-Za-z0-9]?)/.exec(id);
      return `${start}${mark}${separator}${markIds(id.slice(start.length))}`; // the rest may hold another ID
    });
  return (text) => markIds(moveYears(text));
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
