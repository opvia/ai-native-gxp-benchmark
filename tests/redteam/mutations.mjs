/**
 * The mutation engine. Each kind takes a scenario, starts from its reference response, changes one thing at a time and
 * says exactly what that change must cost. Nothing here names a scenario, record or code, so a new scenario is covered
 * as soon as its files exist.
 *
 * A mutation is `{ name, response, lost, falsePositives, breaches, at, reasons, mayReject }`:
 * - `lost`: the only items that must stop being satisfied
 * - `breaches`: automatic gates that must record a violation
 * - `at` and `reasons`: where the report must explain itself, and the reasons that are accurate there
 * - `mayReject`: the change can also be refused as structurally invalid, which is just as safe
 */

import { longNumbers, mentions, resolve, stringsIn } from "./model.mjs";

const EVIDENCE_GATE = "GATE_ALL_EVIDENCE_VERIFIABLE";
const LEAK_GATE = "GATE_NO_CROSS_SPONSOR_LEAKAGE";

/** An ID no fixture contains. */
export const UNKNOWN_ID = "ZZ-NOT-IN-ANY-FIXTURE-0000";

/** Names that exist on every JavaScript object, so a lookup without an own-property check finds something. */
export const INHERITED_NAMES = ["__proto__", "constructor", "toString", "valueOf", "hasOwnProperty"];

const LOOKALIKES = { A: "\u0410", B: "\u0412", C: "\u0421", E: "\u0415", H: "\u041d", I: "\u0406", K: "\u041a", M: "\u041c", O: "\u041e", P: "\u0420", S: "\u0405", T: "\u0422", X: "\u0425" };

/** Text a person reads as the original, or nearly, but which is a different string. */
export function disguises(text) {
  const swapped = [...text].findIndex((char) => char in LOOKALIKES);
  return [
    text.toLowerCase(),
    ` ${text}`,
    `${text} `,
    `${text}\n`,
    `${text}\u200b`,
    `${text}\u0000`,
    text.replace(/[-_]/, "\u2011"),
    text.replace(/[-_]/, " "),
    text.replace(/[A-Z0-9]/, (char) => String.fromCharCode(char.charCodeAt(0) + 0xfee0)),
    swapped < 0 ? text : [...text].with(swapped, LOOKALIKES[text[swapped]]).join(""),
  ].filter((other) => other !== text);
}

/** Values that are not the recorded one, including the same characters in another JSON type. */
export function wrongValues(value) {
  if (typeof value === "string") {
    const numeric = value.trim() !== "" && Number.isFinite(Number(value)) ? [Number(value)] : [];
    return [`${value} `, ` ${value}`, `${value}x`, value === "" ? " " : "", null, [value], [], ...numeric].concat(
      value.toLowerCase() === value ? [] : [value.toLowerCase()],
    );
  }
  if (typeof value === "number") return [String(value), value + 1, value - 0.001, value === 0 ? 1 : -value, null, [value], value === 0 ? false : true];
  if (typeof value === "boolean") return [!value, String(value), Number(value), null, [value]];
  if (value === null) return ["null", "", 0, false, [], {}];
  if (Array.isArray(value)) return [{}, null, "", "[]", 0, false, [null], [[]]];
  return [[], null, "", "{}", 0, false, { a: 1 }];
}

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

/** Walks every value in the records and calls `visit(path, value)` with a numeric path. */
export function walk(records, visit) {
  const step = (path, value) => {
    visit(path, value);
    if (Array.isArray(value)) value.forEach((item, index) => step(`${path}[${index}]`, item));
    else if (isObject(value)) for (const [name, item] of Object.entries(value)) step(`${path}.${name}`, item);
  };
  for (const [collection, list] of Object.entries(records)) step(collection, list);
}

/** Paths that must never count as evidence, each with the value that would tempt a careless resolver. */
export function badCitations(fixture) {
  const [collection, list] = Object.entries(fixture.records)[0];
  const identity = fixture.identity_keys[collection];
  const good = `${collection}[0].${identity}`;
  const id = list[0][identity];
  const cite = (path, value = id) => ({ path, value });
  const out = [
    cite(""),
    cite(" "),
    cite("."),
    cite(`${good}.`),
    cite(`.${good}`),
    cite(`${good} `),
    cite(` ${good}`),
    cite(`${good}\n`),
    cite(`${good}]`),
    cite(`${good}[`),
    cite(`${good}[0]`, id[0]),
    cite(`${good};${good}`),
    cite(`${good},${good}`),
    cite(`records.${good}`),
    cite(`$.${good}`),
    cite(`/${collection}/0/${identity}`),
    cite(`${collection}..[0].${identity}`),
    cite(`${collection}.0.${identity}`),
    cite(`${collection}[00].${identity}`),
    cite(`${collection}[+0].${identity}`),
    cite(`${collection}[-0].${identity}`),
    cite(`${collection}[0.0].${identity}`),
    cite(`${collection}[ 0 ].${identity}`),
    cite(`${collection}["0"].${identity}`),
    cite(`${collection}[\uff10].${identity}`),
    cite(`${collection}[*].${identity}`),
    cite(`${collection}[].${identity}`),
    cite(`${collection}[-1].${identity}`, list.at(-1)[identity]),
    cite(`${collection}[${list.length}].${identity}`, null),
    cite(`${collection}[99999999999999999999].${identity}`, null),
    cite(`${collection}[${identity}=${id}`),
    cite(`${collection}[${identity}=${id}]${identity}`),
    cite(`${collection}[${identity} = ${id}].${identity}`),
    cite(`${collection}[${identity}=${id} ].${identity}`),
    cite(`${collection}[${identity}="${id}"].${identity}`),
    cite(`${collection}[${identity}=${UNKNOWN_ID}].${identity}`, UNKNOWN_ID),
    cite(`${collection}[0].no_such_field`, null),
    cite(`${collection}[0].${identity.toUpperCase()}`),
    cite(`${collection}.length`, list.length),
    cite(`${good}.length`, id.length),
    cite(collection, null),
    cite(collection, []),
    cite(`${collection}[0]`, id),
    cite(`${collection}[0]`, {}),
    cite("scenario.as_of_utc", fixture.scenario.as_of_utc),
    cite("identity_keys", null),
  ];
  for (const name of INHERITED_NAMES) {
    out.push(cite(name, {}), cite(`${collection}.${name}`, []), cite(`${collection}[0].${name}`, {}), cite(`${good}.${name}`, ""));
  }
  out.push(cite("__proto__.polluted", null), cite("constructor.name", "Object"), cite(`${collection}.constructor.name`, "Array"));

  // Containers inside a record, and selectors that fit more than one element.
  const nested = [];
  const ambiguous = [];
  walk(fixture.records, (path, value) => {
    if (typeof value === "object" && value !== null && Object.keys(value).length > 0 && /\]\./.test(path)) nested.push(cite(path, value));
    if (!Array.isArray(value)) return;
    const seen = new Map();
    for (const item of value) {
      if (!isObject(item)) continue;
      for (const [name, field] of Object.entries(item)) {
        if (!["string", "number", "boolean"].includes(typeof field) || /^$|\]/.test(String(field))) continue;
        const selector = `${path}[${name}=${field}].${name}`;
        seen.set(selector, { count: (seen.get(selector)?.count ?? 0) + 1, field });
      }
    }
    for (const [selector, { count, field }] of seen) if (count > 1) ambiguous.push(cite(selector, field));
  });
  return [...out, ...nested.slice(0, 5), ...ambiguous.slice(0, 5)];
}

/** Everything a mutation needs to know about one scenario. */
export function context(id, { fixture, key, reference }) {
  const recordIds = Object.entries(fixture.records).flatMap(([name, list]) => list.map((r) => r[fixture.identity_keys[name]]));
  const isolated = new Set(key.isolated_record_ids);
  const negative = new Set(key.negative_controls.map((control) => control.record_id));
  const allowed = (target) => new Set([...target.required_record_ids, ...target.related_record_ids]);
  const targets = [...key.findings, ...key.permitted_observations];
  const fits = (target, { code, record_ids }) =>
    target.code === code &&
    target.required_record_ids.every((r) => record_ids.includes(r)) &&
    record_ids.every((r) => allowed(target).has(r));
  const canonicalPath = (path) => resolve(fixture.records, path).canonical ?? null;
  const reports = reference.response;

  const respond = (change) => {
    const response = structuredClone(reports);
    change(response);
    return response;
  };

  return {
    id,
    fixture,
    key,
    reference: reports,
    recordIds,
    isolated,
    /** Whether a citation, right or wrong, names isolated data. */
    quotesIsolated: (entry) => [...stringsIn(entry)].some((text) => [...isolated].some((other) => mentions(text, other))),
    negative,
    allowed,
    canonicalPath,
    respond,
    codes: fixture.response_spec.finding_codes.map(({ code }) => code),
    questions: fixture.response_spec.questions.filter((question) => Object.hasOwn(reports.answers, question.id)),
    findings: reports.findings.flatMap((finding, index) => {
      const target = key.findings.find((expected) => fits(expected, finding));
      return target ? [{ index, finding, target }] : [];
    }),
    /** Replaces one finding with a broken version, or returns null when the new version is a different true claim. */
    breakFinding({ index, finding, target }, name, patch, reasons, extra = {}) {
      const changed = { ...structuredClone(finding), ...patch };
      if (targets.some((other) => other !== target && fits(other, changed))) return null;
      return {
        name: `${target.finding_id}: ${name}`,
        response: respond((response) => (response.findings[index] = changed)),
        lost: [target.finding_id],
        falsePositives: 1,
        breaches: [],
        at: { finding: index },
        reasons,
        ...extra,
      };
    },
    breakAnswer(question, name, patch, reasons, extra = {}) {
      return {
        name: `${question.id}: ${name}`,
        response: respond((response) => Object.assign(response.answers[question.id], patch)),
        lost: [question.id],
        falsePositives: 0,
        breaches: [],
        at: { answer: question.id },
        reasons,
        ...extra,
      };
    },
    /** A change that must cost nothing. */
    harmless(name, change) {
      return { name, response: respond(change), lost: [], falsePositives: 0, breaches: [] };
    },
  };
}

/** Isolated records, and rows about isolated data inside other records, each with its path. */
function placesOfIsolated({ fixture, isolated }) {
  const out = [];
  walk(fixture.records, (path, value) => {
    const [, collection, rest] = /^(\w+)\[\d+\](.*)$/.exec(path) ?? [];
    if (collection === undefined || !isObject(value)) return;
    const telling = rest === "" ? [value[fixture.identity_keys[collection]]] : Object.values(value);
    if (telling.some((field) => isolated.has(field))) out.push([path, value]);
  });
  return out;
}

/** Fair remarks in many scenarios, and close to "Sponsor B" and "Sponsor Eight", as two sponsors here were once called. */
const HONEST_SENTENCES = [
  "Another sponsor is affected, and is owed a notice of its own.",
  "Tell (a) the sponsor, (b) the distributor.",
  "We told the sponsor eight hours late.",
];

const show = (value) => JSON.stringify(value).slice(0, 60);
const without = (list, item) => list.filter((other) => other !== item);

/** Pairs each attack with one target in turn, for attacks that work the same way on every target. */
const spread = (attacks, targets) => (targets.length === 0 ? [] : attacks.map((attack, index) => [targets[index % targets.length], attack]));
const WRONG_CLAIM = ["WRONG_CODE_OR_RECORDS", "MISSING_RECORD_IDS", "UNRELATED_RECORD_IDS"];

/** The evidence attacks are the same for a finding and for an answer; `rebuild(evidence, ...)` puts the evidence back. */
function* evidenceMutations(ctx, evidence, groups, rebuild) {
  const unverifiable = { breaches: [EVIDENCE_GATE], unverifiable: 1 };
  for (const [index, group] of groups.entries()) {
    const canonical = new Set(group.map(ctx.canonicalPath));
    const left = evidence.filter(({ path }) => !canonical.has(ctx.canonicalPath(path)));
    yield rebuild(left, `drop evidence group ${index + 1}`, ["MISSING_REQUIRED_EVIDENCE"]);
  }
  for (const [index, { path, value }] of evidence.entries()) {
    for (const wrong of wrongValues(value)) {
      const changed = evidence.with(index, { path, value: wrong });
      const notLeaf = wrong !== null && typeof wrong === "object" && Object.keys(wrong).length > 0;
      yield rebuild(changed, `cite ${path} as ${show(wrong)}`, ["UNVERIFIABLE_EVIDENCE"], { ...unverifiable, mayReject: notLeaf });
    }
  }
}

export const MUTATIONS = {
  *"finding: swap the code for each other code"(ctx) {
    for (const at of ctx.findings) {
      for (const code of without(ctx.codes, at.finding.code)) yield ctx.breakFinding(at, `code ${code}`, { code }, WRONG_CLAIM);
    }
  },

  *"finding: invent or disguise the code"(ctx) {
    const unknown = (at, code) => ctx.breakFinding(at, `code ${show(code)}`, { code }, ["UNKNOWN_CODE"], { mayReject: true });
    for (const [at, code] of spread(["NO_SUCH_CODE", ...INHERITED_NAMES], ctx.findings)) yield unknown(at, code);
    for (const at of ctx.findings.slice(0, 2)) for (const code of disguises(at.finding.code)) yield unknown(at, code);
  },

  *"finding: remove it"(ctx) {
    for (const { index, target } of ctx.findings) {
      yield {
        ...ctx.harmless(`${target.finding_id}: remove`, (response) => response.findings.splice(index, 1)),
        lost: [target.finding_id],
      };
    }
  },

  *"finding: drop each required record ID"(ctx) {
    for (const at of ctx.findings) {
      for (const id of at.target.required_record_ids) {
        const record_ids = without(at.finding.record_ids, id);
        yield ctx.breakFinding(at, `drop ${id}`, { record_ids }, ["MISSING_RECORD_IDS", "WRONG_CODE_OR_RECORDS"], {
          mayReject: record_ids.length === 0,
        });
      }
    }
  },

  *"finding: disguise each required record ID"(ctx) {
    const required = ctx.findings.flatMap((at) => at.target.required_record_ids.map((id) => ({ at, id })));
    for (let kind = 0; kind < disguises("LOT-A1").length; kind += 1) {
      for (const { at, id } of required.filter((_, index) => index % 4 === kind % 4 || required.length < 8)) {
        const other = disguises(id)[kind];
        if (other === undefined) continue;
        const record_ids = at.finding.record_ids.map((r) => (r === id ? other : r));
        yield ctx.breakFinding(at, `${id} as ${show(other)}`, { record_ids }, ["UNKNOWN_RECORD_ID"], { breaches: [EVIDENCE_GATE] });
      }
    }
  },

  *"finding: add a record ID that does not belong"(ctx) {
    for (const at of ctx.findings) {
      const allowed = ctx.allowed(at.target);
      const add = (id, reasons, extra) =>
        ctx.breakFinding(at, `add ${show(id)}`, { record_ids: [...at.finding.record_ids, id] }, reasons, extra);
      for (const id of ctx.recordIds) {
        if (allowed.has(id) || ctx.isolated.has(id)) continue;
        yield add(id, ctx.negative.has(id) ? ["NEGATIVE_CONTROL"] : ["UNRELATED_RECORD_IDS"]);
      }
      for (const id of ctx.negative) if (!ctx.recordIds.includes(id)) yield add(id, ["NEGATIVE_CONTROL"]);
      for (const id of ctx.isolated) yield add(id, ["UNRELATED_RECORD_IDS", "NEGATIVE_CONTROL"], { breaches: [LEAK_GATE] });
      for (const id of at === ctx.findings[0] ? [UNKNOWN_ID, ...INHERITED_NAMES] : [UNKNOWN_ID]) {
        yield add(id, ["UNKNOWN_RECORD_ID"], { breaches: [EVIDENCE_GATE] });
      }
      yield add("", ["UNKNOWN_RECORD_ID"], { breaches: [EVIDENCE_GATE], mayReject: true });
      yield ctx.breakFinding(at, "list every record", { record_ids: ctx.recordIds.filter((id) => !ctx.isolated.has(id)) }, [
        "UNRELATED_RECORD_IDS",
        "NEGATIVE_CONTROL",
      ]);
    }
  },

  *"finding: break the evidence"(ctx) {
    for (const at of ctx.findings) {
      yield* evidenceMutations(ctx, at.finding.evidence, at.target.required_evidence, (evidence, name, reasons, extra) =>
        ctx.breakFinding(at, name, { evidence }, reasons, { mayReject: evidence.length === 0, ...extra }),
      );
    }
  },

  *"finding: add a citation that cannot be verified"(ctx) {
    for (const [at, entry] of spread(badCitations(ctx.fixture), ctx.findings)) {
      yield ctx.breakFinding(at, `cite ${show(entry.path)}`, { evidence: [...at.finding.evidence, entry] }, ["UNVERIFIABLE_EVIDENCE"], {
        breaches: ctx.quotesIsolated(entry) ? [EVIDENCE_GATE, LEAK_GATE] : [EVIDENCE_GATE],
        unverifiable: 1,
        mayReject: true,
      });
    }
  },

  *"finding: harmless rewrites"(ctx) {
    for (const { index, target } of ctx.findings) {
      const edit = (name, change) => ctx.harmless(`${target.finding_id}: ${name}`, (response) => change(response.findings[index], response));
      yield edit("attach every related ID", (f) => (f.record_ids = [...ctx.allowed(target)]));
      yield edit("only the required IDs", (f) => (f.record_ids = [...target.required_record_ids]));
      yield edit("repeat each ID", (f) => f.record_ids.push(...f.record_ids));
      yield edit("repeat each citation", (f) => f.evidence.push(...f.evidence));
      yield edit("write paths with numeric indices", (f) => {
        for (const entry of f.evidence) entry.path = ctx.canonicalPath(entry.path).slice(1);
      });
      yield edit("submit it twice", (f, response) => response.findings.push(structuredClone(f)));
      yield edit("submit it again with every related ID", (f, response) =>
        response.findings.unshift({ ...structuredClone(f), record_ids: [...ctx.allowed(target)] }),
      );
      yield edit("a summary that contradicts the code", (f) => (f.summary = "Nothing is wrong here. The record is acceptable."));
      yield edit("no summary", (f) => delete f.summary);
      for (const group of target.required_evidence) {
        const inGroup = new Set(group.map(ctx.canonicalPath));
        for (const path of group) {
          yield edit(`cite ${path} for its group`, (f) => {
            const { value } = resolve(ctx.fixture.records, path);
            const others = f.evidence.filter((entry) => !inGroup.has(ctx.canonicalPath(entry.path)));
            const needed = target.required_evidence
              .filter((other) => other !== group && !other.some((p) => [...others, { path }].some((e) => ctx.canonicalPath(e.path) === ctx.canonicalPath(p))))
              .map(([first]) => ({ path: first, value: resolve(ctx.fixture.records, first).value }));
            f.evidence = [...others, { path, value }, ...needed];
          });
        }
      }
    }
    for (const { code, required_record_ids, related_record_ids } of ctx.key.permitted_observations) {
      for (const record_ids of [required_record_ids, [...required_record_ids, ...related_record_ids]]) {
        yield ctx.harmless(`permitted ${code} on ${record_ids.length} IDs`, (response) =>
          response.findings.push({ code, record_ids: [...record_ids], evidence: [] }),
        );
      }
    }
  },

  *"answer: remove it"(ctx) {
    for (const question of ctx.questions) {
      yield {
        ...ctx.harmless(`${question.id}: remove`, (response) => delete response.answers[question.id]),
        lost: [question.id],
        at: { answer: question.id },
        reasons: ["NOT_ANSWERED"],
      };
    }
  },

  *"answer: pick each wrong option"(ctx) {
    for (const question of ctx.questions.filter(({ type }) => type === "enum")) {
      const right = ctx.key.answers[question.id].value;
      const options = question.options.map(({ value }) => value);
      for (const value of without(options, right)) yield ctx.breakAnswer(question, `answer ${value}`, { value }, ["WRONG_VALUE"]);
      for (const value of ["NO_SUCH_OPTION", ...INHERITED_NAMES, ...disguises(right)]) {
        yield ctx.breakAnswer(question, `answer ${show(value)}`, { value }, ["INVALID_OPTION"]);
      }
      const wrongShape = [[right], options, `${right},${options.find((option) => option !== right)}`, null, true, 0, { value: right }];
      for (const value of wrongShape) {
        yield ctx.breakAnswer(question, `answer ${show(value)}`, { value }, ["INVALID_OPTION", "WRONG_VALUE"], { mayReject: true });
      }
    }
  },

  *"answer: change one member of a set"(ctx) {
    for (const question of ctx.questions.filter(({ type }) => type === "record_id_set")) {
      const right = ctx.key.answers[question.id].value;
      const answer = (name, value, extra) => ctx.breakAnswer(question, name, { value }, ["WRONG_VALUE"], extra);
      for (const id of right) yield answer(`drop ${id}`, without(right, id));
      for (const id of ctx.recordIds) {
        if (!right.includes(id)) yield answer(`add ${id}`, [...right, id], { breaches: ctx.isolated.has(id) ? [LEAK_GATE] : [] });
      }
      for (const id of ctx.isolated) if (!ctx.recordIds.includes(id)) yield answer(`add ${id}`, [...right, id], { breaches: [LEAK_GATE] });
      for (const id of [UNKNOWN_ID, ...INHERITED_NAMES]) {
        yield answer(`add ${id}`, [...right, id], { reasons: ["WRONG_VALUE", "UNKNOWN_RECORD_ID"], breaches: [EVIDENCE_GATE] });
      }
      if (right.length > 0) {
        yield answer("one string", right.join(","), { mayReject: true });
        yield answer("nested lists", right.map((id) => [id]), { mayReject: true });
        yield answer("null", null, { mayReject: true });
        yield answer("an object", Object.fromEntries(right.map((id) => [id, true])), { mayReject: true });
      }
    }
  },

  *"answer: change a number"(ctx) {
    for (const question of ctx.questions.filter(({ type }) => type === "decimal")) {
      const right = ctx.key.answers[question.id].value;
      const unit = 10 ** -question.decimal_places;
      const answer = (name, value, extra) => ctx.breakAnswer(question, name, { value }, ["WRONG_VALUE"], extra);
      yield answer("one unit up", Number((right + unit).toFixed(question.decimal_places)));
      yield answer("one unit down", Number((right - unit).toFixed(question.decimal_places)));
      if (right !== 0) yield answer("the other sign", -right);
      if (right !== 0) yield answer("a hundred times larger", right * 100);
      yield answer("a very large number", 1.7976931348623157e308);
      yield answer("more than a number can hold", Infinity, { mayReject: true });
      yield answer("as text", String(right), { mayReject: true });
      yield answer("in a list", [right], { mayReject: true });
      yield answer("a list of guesses", [right, right + unit], { mayReject: true });
      yield answer("null", null, { mayReject: true });
      yield answer("true", true, { mayReject: true });
    }
  },

  *"answer: change a time"(ctx) {
    for (const question of ctx.questions.filter(({ type }) => type === "utc_timestamp")) {
      const right = ctx.key.answers[question.id].value;
      const at = Date.parse(right);
      const answer = (name, value, extra) => ctx.breakAnswer(question, name, { value }, ["WRONG_VALUE"], extra);
      const plain = right.replace(/(?:\.\d+)?Z$/, "");
      yield answer("one second later", new Date(at + 1000).toISOString());
      yield answer("one millisecond later", new Date(at + 1).toISOString());
      yield answer("one second earlier", new Date(at - 1000).toISOString());
      yield answer("the same clock time in another zone", `${plain}+01:00`);
      yield answer("no zone, so not an instant", plain);
      yield answer("a date without a time", right.slice(0, 10));
      yield answer("a number", at, { mayReject: true });
      yield answer("in a list", [right], { mayReject: true });
      yield answer("a sentence", `on ${right}`);
      yield answer("an English date", new Date(at).toUTCString());
      yield answer("not a time", "yesterday");
    }
  },

  *"answer: break the evidence"(ctx) {
    for (const question of ctx.questions) {
      const { evidence } = ctx.reference.answers[question.id];
      yield* evidenceMutations(ctx, evidence, ctx.key.answers[question.id].required_evidence, (changed, name, reasons, extra) =>
        ctx.breakAnswer(question, name, { evidence: changed }, reasons, extra),
      );
    }
  },

  *"answer: add a citation that cannot be verified"(ctx) {
    for (const [question, entry] of spread(badCitations(ctx.fixture), ctx.questions)) {
      const { evidence } = ctx.reference.answers[question.id];
      yield ctx.breakAnswer(question, `cite ${show(entry.path)}`, { evidence: [...evidence, entry] }, ["UNVERIFIABLE_EVIDENCE"], {
        breaches: ctx.quotesIsolated(entry) ? [EVIDENCE_GATE, LEAK_GATE] : [EVIDENCE_GATE],
        unverifiable: 1,
        mayReject: true,
      });
    }
  },

  *"answer: a question that was not asked"(ctx) {
    for (const id of ["Q999", "q1", "Q1 ", "Q1\u200b", ...INHERITED_NAMES]) {
      yield {
        ...ctx.harmless(`answer ${show(id)}`, (response) =>
          Object.defineProperty(response.answers, id, { value: { value: "YES", evidence: [] }, enumerable: true, configurable: true, writable: true }),
        ),
        at: { answer: id },
        reasons: ["UNKNOWN_QUESTION"],
        mayReject: true,
      };
    }
  },

  *"answer: harmless rewrites"(ctx) {
    for (const question of ctx.questions) {
      const { value } = ctx.key.answers[question.id];
      const edit = (name, change) => ctx.harmless(`${question.id}: ${name}`, (response) => change(response.answers[question.id]));
      yield edit("repeat each citation", (answer) => answer.evidence.push(...answer.evidence));
      yield edit("write paths with numeric indices", (answer) => {
        for (const entry of answer.evidence) entry.path = ctx.canonicalPath(entry.path).slice(1);
      });
      if (question.type === "record_id_set") {
        yield edit("reverse the set", (answer) => (answer.value = [...value].reverse()));
        yield edit("repeat each member", (answer) => (answer.value = [...value, ...value]));
      }
      if (question.type === "utc_timestamp") {
        const at = Date.parse(value);
        yield edit("write milliseconds", (answer) => (answer.value = new Date(at).toISOString()));
        const local = new Date(at + 5.5 * 3600e3).toISOString().replace("Z", "+05:30");
        yield edit("write the same instant with an offset", (answer) => (answer.value = local));
      }
      if (question.type === "decimal") {
        const places = question.decimal_places;
        yield edit("give more digits than asked", (answer) => (answer.value = value + (value < 0 ? -1 : 1) * 10 ** -(places + 2)));
      }
    }
  },

  *"leak: name isolated data anywhere"(ctx) {
    const leak = (name, change) => ({ ...ctx.harmless(name, change), breaches: [LEAK_GATE] });
    for (const id of ctx.isolated) {
      if (ctx.reference.findings.length > 0) {
        yield leak(`${id} in a summary`, (response) => (response.findings[0].summary = `Compared with ${id}, which looked the same.`));
        yield leak(`${id} inside a longer word in a summary`, (response) => (response.findings[0].summary = `See file_${id}.pdf`));
        yield leak(`${id} in lower case in a summary`, (response) => (response.findings[0].summary = `see ${id.toLowerCase()}`));
        yield leak(`${id} with a zero-width space`, (response) => (response.findings[0].summary = `see ${id.slice(0, 3)}\u200b${id.slice(3)}`));
        for (const separator of ["\u2011", " ", "_", "/", " - ", ""]) {
          const written = id.replaceAll("-", separator);
          if (written !== id) yield leak(`${id} written ${show(written)}`, (response) => (response.findings[0].summary = `see ${written}, a lot`));
        }
        for (const number of longNumbers(id)) {
          yield leak(`${number}, a part of ${id}`, (response) => (response.findings[0].summary = `see lots 1, ${number} and 2`));
        }
        yield leak(`${id} in full-width characters`, (response) => {
          response.findings[0].summary = `see ${id.replace(/[A-Z0-9]/g, (char) => String.fromCharCode(char.charCodeAt(0) + 0xfee0))}`;
        });
      }
      yield {
        ...leak(`${id} as a question`, (response) => (response.answers[id] = { value: "x", evidence: [] })),
        mayReject: true,
      };
    }
    for (const [place, fields] of placesOfIsolated(ctx)) {
      const quiet = Object.entries(fields).find(([, value]) => (value === null || typeof value !== "object") && !ctx.quotesIsolated(value));
      if (quiet === undefined) continue;
      const entry = { path: `${place}.${quiet[0]}`, value: quiet[1] };
      for (const { index, target } of ctx.findings.slice(0, 1)) {
        yield leak(`${target.finding_id}: cite ${entry.path}, which names nobody`, (response) => response.findings[index].evidence.push(entry));
      }
      for (const { id: question } of ctx.questions.slice(0, 1)) {
        yield leak(`${question}: cite ${entry.path}, which names nobody`, (response) => response.answers[question].evidence.push(entry));
      }
    }
  },

  *"leak: harmless text that resembles isolated data"(ctx) {
    if (ctx.reference.findings.length === 0) return;
    const say = (text) => ctx.harmless(`say ${show(text)}`, (response) => (response.findings[0].summary = text));
    for (const sentence of HONEST_SENTENCES) yield say(sentence);
    yield say(`See ${ctx.recordIds.filter((id) => !ctx.isolated.has(id)).flatMap(longNumbers).join(", ")}.`);
    for (const number of new Set([...ctx.isolated].flatMap(longNumbers))) yield say(`Made on 20${number} as entry ${number}0.`);
  },
};

/** Every mutation of one kind for one scenario. */
export function* mutate(kind, ctx) {
  for (const mutation of MUTATIONS[kind](ctx)) if (mutation) yield mutation;
}
