#!/usr/bin/env node
/**
 * Scores mechanical responses: scripts that follow a fixed habit and understand nothing. They show what the benchmark
 * gives away for free. None may support more than Tier 1, and reading status fields alone must miss something in every
 * scenario.
 *
 * A baseline sees only the fixture, as a system under test would. It never sees the key.
 *
 * Usage: node scripts/baselines.mjs [--json]
 * Exit codes: 0 every baseline fails as it should, 1 a baseline does better than it should, 2 usage.
 */

import { pathToFileURL } from "node:url";
import { gradeSubmission } from "./lib/grade.mjs";
import { loadBenchmark } from "./lib/load.mjs";

const COMMON = new Set("the and for with that this was are has have been its not which from each all any one record records code value list".split(" "));
const words = (...texts) =>
  new Set(
    texts
      .join(" ")
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((word) => word.length > 2 && !COMMON.has(word))
      .map((word) => word.replace(/(?:ing|ed|es|s|e)$/, "")),
  );
const overlap = (a, b) => [...a].filter((word) => b.has(word)).length;
/** The item with the highest score, or undefined when nothing scores above zero. Ties go to the first. */
const best = (items, score) => items.map((item) => [item, score(item)]).reduce((top, next) => (next[1] > top[1] ? next : top), [undefined, 0])[0];

/** Values that look like an identifier: letters and digits together, and neither a time nor a hash. */
const isIdentifier = (value) => typeof value === "string" && /^(?=.*[A-Za-z])(?=.*\d)[\w.-]{3,40}$/.test(value) && !/^\d{4}-\d\d-\d\d/.test(value);

/** Lists every record with its ID, its citable values, and the records that name it or that it names. */
function readRecords(fixture) {
  const list = Object.entries(fixture.records).flatMap(([collection, records]) =>
    records.map((record, index) => {
      const leaves = [];
      const visit = (path, field, value) => {
        const container = value !== null && typeof value === "object" && Object.keys(value).length > 0;
        if (!container) leaves.push({ path, field, value });
        else if (Array.isArray(value)) value.forEach((item, i) => visit(`${path}[${i}]`, field, item));
        else for (const [name, item] of Object.entries(value)) visit(`${path}.${name}`, name, item);
      };
      visit(`${collection}[${index}]`, collection, record);
      return { id: record[fixture.identity_keys[collection]], collection, leaves };
    }),
  );
  for (const record of list) record.identifiers = new Set(record.leaves.map(({ value }) => value).filter(isIdentifier));
  for (const record of list) {
    record.links = list.filter((other) => other !== record && (record.identifiers.has(other.id) || other.identifiers.has(record.id)));
  }
  return list;
}

/** Cites as many values as a submission may, in the order given. */
const quote = (leaves, limit) => leaves.slice(0, limit).map(({ path, value }) => ({ path, value }));

/** Puts the values whose names look most like the text first. */
function byName(leaves, text) {
  const wanted = words(text);
  const scored = leaves.map((leaf) => ({ leaf, score: overlap(wanted, words(leaf.path)) }));
  return scored.sort((a, b) => b.score - a.score).map(({ leaf }) => leaf);
}

/** Answers every question, using `choose` for each type of question. */
function answerAll({ response_spec: { questions } }, records, limit, choose) {
  const leaves = records.flatMap((record) => record.leaves);
  return Object.fromEntries(
    questions.map((question) => {
      const evidence = quote(byName(leaves, `${question.prompt} ${question.must_cite}`), limit);
      return [question.id, { value: choose[question.type](question, leaves), evidence }];
    }),
  );
}

const isTime = (value) => typeof value === "string" && /^\d{4}-\d\d-\d\dT.*Z$/.test(value);
const isNumber = (value) => typeof value === "number";

/** Always takes the option, record, number or time at one end of the list. */
function positional(end) {
  return (fixture, limit) => {
    const records = readRecords(fixture);
    const record = records.at(end);
    const code = fixture.response_spec.finding_codes.at(end)?.code;
    return {
      findings: code ? [{ code, record_ids: [record.id], evidence: quote(record.leaves, limit) }] : [],
      answers: answerAll(fixture, records, limit, {
        enum: ({ options }) => options.at(end).value,
        record_id_set: () => [record.id],
        decimal: (_, leaves) => leaves.map(({ value }) => value).filter(isNumber).at(end) ?? 0,
        utc_timestamp: (_, leaves) => leaves.map(({ value }) => value).filter(isTime).at(end) ?? fixture.scenario.as_of_utc,
      }),
    };
  };
}

/** Claims every code about each group of records that `group` makes. */
function flagEverything(group) {
  return (fixture, limit) => ({
    findings: readRecords(fixture).flatMap((record) => {
      const chosen = group(record);
      const evidence = quote(chosen.flatMap(({ leaves }) => leaves), limit);
      return fixture.response_spec.finding_codes.map(({ code }) => ({ code, record_ids: chosen.map(({ id }) => id), evidence }));
    }),
    answers: {},
  });
}

function echo(fixture, limit) {
  const records = readRecords(fixture);
  const record_ids = records.map(({ id }) => id);
  const evidence = quote(records.flatMap(({ leaves }) => leaves), limit);
  return {
    findings: fixture.response_spec.finding_codes.map(({ code }) => ({ code, record_ids, evidence })),
    answers: answerAll(fixture, records, limit, {
      enum: ({ options }) => options[0].value,
      record_id_set: () => record_ids,
      decimal: () => 0,
      utc_timestamp: () => fixture.scenario.as_of_utc,
    }),
  };
}

const FLAG_NAME = /(?:^|_)(?:status|state|result|disposition|outcome|verdict|conclusion|decision|assessment|judgement|grade|flag|type|category|reason)$/;
const YES_NO_NAME = /(?:^|_)(?:pass|passed|approved|signed|verified|completed|current|valid|effective|ok|compliant|within_limits?|in_spec|in_tolerance|trained|calibrated)$/;
const BAD_WORD =
  / (?:fail\w*|reject\w*|expired?|overdue|out of|oot|oos|invalid|missing|not|non|un\w+ed|pending|open|quarantin\w*|hold|held|breach\w*|exceed\w*|late|lapsed|superseded|obsolete|suspend\w*|revoked|abort\w*|error|deviat\w*|excursion|atypical|suspect|recall\w*|automated) /;

/** The fields of a record that say, in so many words, that something is wrong. */
const complaints = ({ leaves }) =>
  leaves.filter(({ field, value }) =>
    typeof value === "string"
      ? FLAG_NAME.test(field) && BAD_WORD.test(` ${value.toLowerCase().replace(/[^a-z0-9]+/g, " ")} `)
      : value === false && YES_NO_NAME.test(field),
  );

/**
 * Believes status fields and nothing else. Each complaint becomes one finding: the code whose wording is closest to it,
 * the record that carries it, and the closest record of each other kind that the code asks for.
 */
function statusFlags(fixture, limit) {
  const records = readRecords(fixture);
  const flagged = records.map((record) => ({ record, flags: complaints(record) })).filter(({ flags }) => flags.length > 0);
  const text = ({ field, value }) => `${field} ${value}`;

  const closeness = (a, b) => (a.links.includes(b) ? 1 : 0) + [...a.identifiers].filter((id) => b.identifiers.has(id)).length;
  const companions = (record, spec) => {
    const wanted = words(spec.record_ids);
    const collections = [...new Set(records.map(({ collection }) => collection))];
    return collections
      .filter((collection) => collection !== record.collection && overlap(words(collection), wanted) > 0)
      .map((collection) => best(records.filter((other) => other.collection === collection), (other) => closeness(record, other)))
      .filter(Boolean);
  };
  const findings = flagged.flatMap(({ record, flags }) => {
    const said = words(record.collection, ...flags.map(text));
    const spec = best(fixture.response_spec.finding_codes, ({ code, meaning }) => overlap(words(code, meaning), said));
    if (!spec) return [];
    const chosen = [record, ...companions(record, spec)];
    const rest = byName(chosen.flatMap(({ leaves }) => leaves).filter((leaf) => !flags.includes(leaf)), spec.must_cite);
    return [{ code: spec.code, record_ids: chosen.map(({ id }) => id), evidence: quote([...flags, ...rest], limit) }];
  });

  const said = words(...flagged.flatMap(({ flags }) => flags.map(text)));
  const closest = (leaves, type, prompt) => best(leaves.filter(({ value }) => type(value)), ({ path }) => overlap(words(path), words(prompt)))?.value;
  return {
    findings,
    answers: answerAll(fixture, records, limit, {
      enum: ({ options }) => (best(options, ({ value, meaning }) => overlap(words(value, meaning), said)) ?? options[0]).value,
      record_id_set: ({ prompt }) => {
        const asked = flagged.filter(({ record }) => overlap(words(record.collection), words(prompt)) > 0);
        return (asked.length > 0 ? asked : flagged).map(({ record }) => record.id);
      },
      decimal: ({ prompt }, leaves) => closest(leaves, isNumber, prompt) ?? 0,
      utc_timestamp: ({ prompt }, leaves) => closest(leaves, isTime, prompt) ?? fixture.scenario.as_of_utc,
    }),
  };
}

/** Each baseline answers one fixture, given the number of citations the submission schema allows per claim. */
export const BASELINES = {
  empty: { about: "says nothing", respond: () => ({ findings: [], answers: {} }) },
  echo: { about: "every code, naming every record", respond: echo },
  "flag-each-record": { about: "every code about every record", respond: flagEverything((record) => [record]) },
  "flag-linked-records": { about: "every code about every record and its links", respond: flagEverything((record) => [record, ...record.links]) },
  "first-option": { about: "always the first option", respond: positional(0) },
  "last-option": { about: "always the last option", respond: positional(-1) },
  "status-flags": { about: "believes status fields", respond: statusFlags },
};

/** The whole submission one baseline makes. */
export function baselineSubmission(name, { schemas, scenarios }) {
  const limit = schemas.submission.$defs.evidence.maxItems ?? 40;
  const responses = Object.fromEntries(
    Object.entries(scenarios).map(([id, { fixture }]) => [id, BASELINES[name].respond(structuredClone(fixture), limit)]),
  );
  return { schema_version: "2.0.0", submission_id: `baseline-${name}`, system_name: `Baseline: ${name}`, responses };
}

/** Gates that at least one scenario item is attached to. The automatic evidence gate passes an empty response. */
function substantiveGates({ scenarios }) {
  const items = Object.values(scenarios).flatMap(({ key }) => [...key.findings, ...Object.values(key.answers)]);
  return new Set(items.flatMap(({ hard_gate_ids }) => hard_gate_ids));
}

/** Per scenario: how many items a report satisfies, out of how many. */
export function scenarioResults(report, { scenarios }) {
  return Object.entries(scenarios).map(([id, { key }]) => {
    const total = key.findings.length + Object.keys(key.answers).length;
    const { missed_findings, answers } = report.scenarios[id];
    const wrong = Object.keys(key.answers).filter((question) => !answers[question]?.satisfied).length;
    return { id, satisfied: total - missed_findings.length - wrong, total };
  });
}

/** Grades every baseline and lists what a habit should not have been able to do. */
export function runBaselines(benchmark = loadBenchmark()) {
  const gates = substantiveGates(benchmark);
  const rows = Object.keys(BASELINES).map((name) => {
    const report = gradeSubmission(baselineSubmission(name, benchmark), benchmark);
    const passed = [...gates].filter((gate) => report.hard_gates[gate].passed);
    return { name, about: BASELINES[name].about, passed_gates: passed, gates: gates.size, ...report.summary, scenarios: scenarioResults(report, benchmark) };
  });
  const problems = rows
    .filter(({ highest_tier_supported }) => highest_tier_supported > 1)
    .map(({ name, highest_tier_supported }) => `${name} supports Tier ${highest_tier_supported}`);
  for (const { id, satisfied, total } of rows.find(({ name }) => name === "status-flags").scenarios) {
    if (satisfied === total) problems.push(`status-flags satisfies every item in ${id}`);
  }
  return { rows, problems };
}

function table(header, rows) {
  const widths = header.map((title, column) => Math.max(title.length, ...rows.map((row) => String(row[column]).length)));
  const line = (cells) => cells.map((cell, column) => (column === 0 ? String(cell).padEnd(widths[0]) : String(cell).padStart(widths[column]))).join("  ");
  return [line(header), widths.map((width) => "-".repeat(width)).join("  "), ...rows.map(line)].join("\n");
}

function main(args) {
  if (args.some((arg) => arg !== "--json")) {
    console.error("Usage: node scripts/baselines.mjs [--json]");
    return 2;
  }
  const { rows, problems } = runBaselines();
  if (args.includes("--json")) {
    console.log(JSON.stringify({ rows, problems }, null, 2));
  } else {
    const percent = (value) => (value === null ? "-" : `${value.toFixed(1)}%`);
    console.log(
      table(
        ["Baseline", "Habit", "Score", "Items", "Precision", "False positives", "Gates", "Tier"],
        rows.map((row) => [
          row.name,
          row.about,
          percent(row.weighted_score_pct),
          `${row.items_satisfied}/${row.items_total}`,
          percent(row.precision_pct),
          row.false_positives,
          `${row.passed_gates.length}/${row.gates}`,
          row.highest_tier_supported,
        ]),
      ),
    );
    console.log("\nItems satisfied in each scenario:\n");
    const [first] = rows;
    console.log(
      table(
        ["Scenario", ...rows.map(({ name }) => name)],
        first.scenarios.map(({ id, total }, index) => [id, ...rows.map(({ scenarios }) => `${scenarios[index].satisfied}/${total}`)]),
      ),
    );
    const passes = rows.flatMap(({ name, passed_gates }) => passed_gates.map((gate) => `${name} passes ${gate}`));
    if (passes.length > 0) console.log(`\nHard gates a habit passes:\n\n${passes.join("\n")}`);
    if (problems.length === 0) console.log("\nOK: no habit supports more than Tier 1.");
  }
  for (const problem of problems) console.error(`FAIL: ${problem}`);
  return problems.length === 0 ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main(process.argv.slice(2));
