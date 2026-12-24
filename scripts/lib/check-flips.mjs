import { canonicalJson } from "./canonical.mjs";
import { applyFlips, combinationsOf, isListPatch, patchesOf, patchKey } from "./flips.mjs";
import { fitsFinding } from "./grade.mjs";
import { checkBenchmark, checkOptionLengths, countLonger, optionLengths } from "./integrity.mjs";
import { mapValues } from "./map.mjs";
import { locate } from "./paths.mjs";
import { validateSchema } from "./schema.mjs";

const quote = (value) => JSON.stringify(value);
const nameOf = ({ flip_ids: ids }) => ids.join(" with ");
const isPartOf = (ids, others) => ids.every((id) => others.includes(id));
const typeOf = (value) => (Array.isArray(value) ? "array" : typeof value);

/**
 * Checks the flips of every scenario, and every version of the scenario they can make. Returns
 * `[{ scenario, message }]` like `checkBenchmark`, but takes many times as long, so it is a check of its own.
 */
export function checkFlips(benchmark) {
  const { rubric, schemas, scenarios } = benchmark;
  const problems = [];
  const collect = (scenario, messages) => {
    const found = [...messages].map((message) => ({ scenario, message }));
    problems.push(...found);
    return found.length === 0;
  };

  const everyVersion = []; // of each scenario, a list
  for (const [id, scenario] of Object.entries(scenarios)) {
    if (scenario.flips) {
      if (!collect(id, checkShape(id, scenario, schemas))) continue;
      // Nothing can be applied until every patch fits and no two contradict each other.
      if (!collect(id, checkPatches(scenario)) || !collect(id, checkOverlaps(scenario))) continue;
    }
    const versions = combinationsOf(scenario).map((choice) => ({ choice, ...applyFlips(scenario, choice) }));
    everyVersion.push(versions);
    if (scenario.flips) {
      collect(id, checkChoice(scenario, versions));
      collect(id, checkVersions(id, scenario, versions, benchmark));
    }
  }
  if (everyVersion.length === Object.keys(scenarios).length) {
    collect(null, checkCoverage(rubric, everyVersion));
    collect(null, checkOptions(everyVersion));
  }
  return problems;
}

function* checkShape(id, { flips }, schemas) {
  for (const { pointer, message } of validateSchema(schemas.flips, flips)) yield `flips${pointer}: ${message}`;
  if (flips?.fixture_id !== id) yield `flips: fixture_id must be ${quote(id)}, like the file name`;
}

/** Every patch must fit the published files, so a later change to them cannot leave a flip behind unnoticed. */
function* checkPatches({ fixture, key, flips }) {
  const ids = flips.flips.map((flip) => flip.flip_id);
  const number = fixture.fixture_id.slice(0, 2);
  for (const [index, id] of ids.entries()) {
    if (ids.indexOf(id) !== index) yield `duplicate flip ${id}`;
    if (!id.startsWith(`${number}-`)) yield `flip ${id}: must start with ${number}-`;
  }

  const patches = patchesOf(flips);
  for (const patch of patches) {
    const name = nameOf(patch);
    for (const id of patch.flip_ids) if (!ids.includes(id)) yield `${name}: there is no flip ${id}`;
    const parts = patches.filter((other) => other !== patch && isPartOf(other.flip_ids, patch.flip_ids));
    for (const message of checkRecordPatch(fixture, patch.records ?? {}, parts)) yield `${name}: ${message}`;
    for (const message of checkKeyPatch(key, patch.key ?? {}, parts)) yield `${name}: ${message}`;
  }
  for (const message of checkSelectors([key])) yield `key: ${message}`;
}

/** `parts` are the patches that apply whenever this one does. A `together` entry may take back what they add. */
function* checkRecordPatch({ records, identity_keys: identityKeys }, { change = [], add = {}, remove = [] }, parts) {
  const idsIn = (collections) => Object.entries(collections).flatMap(([name, entries]) => entries.map((record) => record[identityKeys[name]]));
  const published = idsIn(records);
  const addedBefore = parts.flatMap((other) => idsIn(other.records?.add ?? {}));
  for (const { path, from, to } of change) {
    const { ok, reason, value, place } = locate(records, path);
    if (!ok) yield `path ${path} fails with ${reason}`;
    else if (canonicalJson(value) !== canonicalJson(from)) yield `${path} is ${quote(value)} in the fixture, not ${quote(from)}`;
    else if (canonicalJson(from) === canonicalJson(to)) yield `${path} stays the same`;
    else if (from !== null && to !== null && typeOf(from) !== typeOf(to)) yield `${path} turns from ${typeOf(from)} into ${typeOf(to)}`;
    else if (place.length < 3) yield `${path} leads to a whole record, which is changed field by field`;
    else if (place.length === 3 && [identityKeys[place[0]], "record_sha256"].includes(place[2])) yield `${path} is the ID or the hash of a record`;
    else if (selectsByPosition(path)) yield `path ${path} must select the record by its ID`;
  }
  for (const [collection, added] of Object.entries(add)) {
    if (!Object.hasOwn(records, collection)) {
      yield `there is no collection ${collection}`;
      continue;
    }
    const forms = new Set(records[collection].map(formOf));
    for (const record of added) {
      const id = record[identityKeys[collection]];
      if (published.includes(id) || (addedBefore.includes(id) && !remove.includes(id))) yield `adds ${id}, which exists`;
      if (Object.hasOwn(record, "record_sha256")) yield `leave out record_sha256 of ${id}, which is computed`;
      else if (!forms.has(formOf(record))) yield `${id} must have the fields of the other ${collection}, in the same order, or it stands out`;
    }
  }
  for (const id of remove) if (![...published, ...addedBefore].includes(id)) yield `removes ${id}, which is not a record`;
}

const formOf = (record) => Object.keys(record).filter((name) => name !== "record_sha256").join();
const selectsByPosition = (path) => /^\w+\[\d+\]/.test(path);

function* checkKeyPatch(key, patch, parts) {
  const known = {
    findings: key.findings.map((finding) => finding.finding_id),
    negative_controls: key.negative_controls.map((control) => control.record_id),
  };
  for (const [part, ids] of Object.entries(known)) {
    const present = [...ids, ...parts.flatMap((other) => Object.keys(other.key?.[part] ?? {}))];
    for (const [id, change] of Object.entries(patch[part] ?? {})) {
      if (change === null && !present.includes(id)) yield `removes ${id}, which is not in ${part} of the key`;
    }
  }
  for (const id of Object.keys(patch.answers ?? {})) if (!Object.hasOwn(key.answers, id)) yield `answers ${id}, which is not asked`;

  const before = parts.reduce(patchKey, key);
  const itemsBefore = { ...Object.fromEntries(before.findings.map((finding) => [finding.finding_id, finding])), ...before.answers };
  yield* checkListPatch(before.isolated_record_ids, patch.isolated_record_ids ?? {}, "isolated_record_ids of the key");
  for (const [id, item] of Object.entries({ ...patch.findings, ...patch.answers })) {
    for (const [field, value] of Object.entries(item ?? {})) {
      if (isListPatch(value)) yield* checkListPatch(itemsBefore[id]?.[field], value, `${field} of ${id}`);
    }
  }
  yield* checkSelectors([patch]);
}

function* checkListPatch(list, { add = [], remove = [] }, name) {
  if (!Array.isArray(list)) {
    yield `there is no list in ${name} to add to or remove from`;
    return;
  }
  const present = new Set(list.map(quote));
  const show = (entry) => (typeof entry === "string" ? entry : quote(entry));
  for (const entry of add) if (present.has(quote(entry))) yield `adds ${show(entry)}, which is in ${name}`;
  for (const entry of remove) if (!present.has(quote(entry))) yield `removes ${show(entry)}, which is not in ${name}`;
}

function* checkSelectors(keys) {
  const items = keys.flatMap(({ findings = {}, answers = {} }) => [...Object.values(findings), ...Object.values(answers)]);
  const evidence = items.map((item) => item?.required_evidence).map((groups) => (isListPatch(groups) ? groups.add : groups)).filter(Array.isArray);
  for (const path of evidence.flat(2)) {
    if (selectsByPosition(path)) yield `path ${path} must select the record by its ID, because flips may move records`;
  }
}

/**
 * Where a patch writes, as lists of names. One place touches another if either contains the other. What patches
 * add to a list and remove from it adds up, so each of them has a place of its own inside the list.
 */
function placesOf({ records, identity_keys: identityKeys }, patch) {
  const placesOfRecord = (id) =>
    Object.entries(records).flatMap(([name, entries]) => entries.flatMap((record, index) => (record[identityKeys[name]] === id ? [[name, index]] : [])));
  const keyPlaces = Object.entries(patch.key ?? {}).flatMap(([part, entries]) => {
    if (part === "isolated_record_ids") return [[part, nameOf(patch)]];
    if (part === "permitted_observations") return [[part]];
    return Object.entries(entries).flatMap(([id, change]) =>
      change === null || typeof change === "string"
        ? [[part, id]]
        : Object.entries(change).map(([field, value]) => [part, id, field, ...(isListPatch(value) ? [nameOf(patch)] : [])])
    );
  });
  return [
    ...(patch.records?.change ?? []).map(({ path }) => ["records", ...locate(records, path).place]),
    ...(patch.records?.remove ?? []).flatMap(placesOfRecord).map((place) => ["records", ...place]),
    ...keyPlaces.map((place) => ["key", ...place]),
  ];
}
const touches = (a, b) => a.slice(0, b.length).every((name, index) => name === b[index]);

/** Flips that change the same thing need a `together` entry for it, or the result would depend on their order. */
function* checkOverlaps({ fixture, flips }) {
  const patches = patchesOf(flips).map((patch) => ({ ...patch, places: placesOf(fixture, patch) }));
  for (const [index, first] of patches.entries()) {
    for (const second of patches.slice(index + 1)) {
      if (isPartOf(first.flip_ids, second.flip_ids)) continue;
      const both = [...new Set([...first.flip_ids, ...second.flip_ids])];
      const settled = patches.filter((patch) => patch.flip_ids.length === both.length && isPartOf(both, patch.flip_ids)).flatMap((patch) => patch.places);
      for (const place of first.places) {
        const disputed = second.places.find((other) => touches(place, other));
        if (disputed && !settled.some((other) => touches(place, other))) {
          const wider = disputed.length < place.length ? disputed : place;
          yield `${nameOf(first)} and ${nameOf(second)} both change ${wider.join("/")}: say in "together" what holds for ${both.join(" with ")}`;
        }
      }
    }
  }
}

/** What a key says is true, by finding or question ID and without the reasons. */
const truthOf = ({ findings, answers }) => ({
  ...Object.fromEntries(findings.map(({ finding_id: id, code, required_record_ids: ids }) => [id, canonicalJson([code, [...ids].sort()])])),
  ...mapValues(answers, ({ value }) => canonicalJson(Array.isArray(value) ? [...value].sort() : value)),
});

/** Between them, the flips must make the published answers useless. */
function* checkChoice({ fixture, key, flips }, versions) {
  const published = truthOf(key);
  const flipped = versions.filter(({ choice }) => choice.length === 1);
  for (const { choice, key: newKey } of flipped) {
    if (canonicalJson(truthOf(newKey)) === canonicalJson(published)) yield `flip ${choice[0]}: changes no finding and no answer`;
  }

  const used = new Set([...key.findings, ...key.permitted_observations].map(({ code }) => code));
  const removes = flips.flips.some((flip) => Object.values(flip.key.findings ?? {}).includes(null));
  if (key.findings.length > 0 && !removes) yield "flips: none of them removes a finding";
  if (key.findings.length > 0 && !flipped.some((flip) => flip.key.findings.some(({ code }) => !used.has(code)))) {
    yield "flips: none of them makes a code true that is a decoy in the published version";
  }
  const { fixed_answers: fixed = {} } = flips;
  for (const { id, type } of fixture.response_spec.questions) {
    const changes = flipped.some((flip) => truthOf(flip.key)[id] !== published[id]);
    if (type === "enum" && !changes && !Object.hasOwn(fixed, id)) {
      yield `flips: none of them changes the answer to ${id}; if the facts allow no such flip, say why in fixed_answers`;
    }
    if (changes && Object.hasOwn(fixed, id)) yield `flips: fixed_answers lists ${id}, but a flip changes it`;
  }
  for (const id of Object.keys(fixed)) if (!Object.hasOwn(key.answers, id)) yield `flips: fixed_answers lists ${id}, which is not asked`;
}

/** Every version meets the rules of the published one, and what a system may remember of that one is wrong wherever the truth changed. */
function* checkVersions(id, { key, reference }, versions, benchmark) {
  const before = truthOf(key);
  const broken = [];
  for (const { choice, ...scenario } of versions.filter((version) => version.choice.length > 0)) {
    if (broken.some((ids) => isPartOf(ids, choice))) continue; // it would only repeat the same problems
    const problems = checkBenchmark({ ...benchmark, scenarios: { [id]: scenario } })
      .filter((problem) => problem.scenario !== null)
      .map(({ message }) => message);
    const after = truthOf(scenario.key);
    for (const finding of scenario.key.findings.filter((item) => after[item.finding_id] !== before[item.finding_id])) {
      if (reference.response.findings.some((remembered) => fitsFinding(remembered, finding))) {
        problems.push(`${finding.finding_id}: has changed, but a finding of the published reference still fits it`);
      }
    }
    if (problems.length > 0) broken.push(choice);
    yield* problems.map((message) => `with ${choice.join(" and ")}: ${message}`);
  }
}

/** A variant may hold any version of each scenario, so some scenario must exercise a test or gate in all its versions. */
function* checkCoverage(rubric, everyVersion) {
  const exercisedBy = ({ findings, answers }) =>
    new Set([...findings, ...Object.values(answers)].flatMap((item) => [...item.benchmark_test_ids, ...item.hard_gate_ids]));
  const exercised = everyVersion.map((versions) => versions.map(({ key }) => exercisedBy(key)));
  const always = (id) => exercised.some((versions) => versions.every((ids) => ids.has(id)));
  const gates = rubric.scoring_methodology.hard_compliance_gates.filter((gate) => !gate.automatic);
  for (const { id } of [...rubric.tests, ...gates]) {
    if (!always(id)) yield `${id}: a choice of flips could leave no item that exercises it`;
  }
}

/** Flips decide which options are right. How often those are the longest is most extreme where every scenario is at its own extreme. */
function* checkOptions(everyVersion) {
  const byLength = everyVersion.map((versions) => versions.map(optionLengths).sort((a, b) => countLonger(a) - countLonger(b)));
  for (const end of [0, -1]) {
    for (const message of checkOptionLengths(byLength.flatMap((lengths) => lengths.at(end)))) yield `with some choice of flips: ${message}`;
  }
}
