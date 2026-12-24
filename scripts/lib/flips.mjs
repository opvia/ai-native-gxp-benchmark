import { hashRecord } from "./canonical.mjs";
import { copyWithNewHashes, quotesHashes, versionsByHash } from "./hashes.mjs";
import { mapValues } from "./map.mjs";
import { locate, replaceAt, resolvePath } from "./paths.mjs";
import { QUESTION_TYPES } from "./values.mjs";

/**
 * A flip is a small change to the facts of a scenario that changes the right answer. `flips/NN-slug.json`
 * lists the flips of a scenario. Any choice of them can be applied, so four flips make sixteen versions,
 * and the published files are the version without any.
 */

/** Every choice of flips, from none to all. */
export const combinationsOf = ({ flips }) =>
  (flips?.flips ?? []).reduce((choices, { flip_id: id }) => [...choices, ...choices.map((choice) => [...choice, id])], [[]]);

/** Every flip and every `together` entry as a patch that applies when all its `flip_ids` do. The most specific comes last. */
export const patchesOf = ({ flips, together = [] }) =>
  [...flips.map(({ flip_id: id, ...patch }) => ({ flip_ids: [id], ...patch })), ...together]
    .sort((a, b) => a.flip_ids.length - b.flip_ids.length);

/** The IDs of the findings and answers that are not the same in two keys of one scenario. Their evidence and reasons do not count. */
export function changedItems({ response_spec: { questions } }, before, after) {
  const conclusionsOf = ({ findings }) =>
    new Map(findings.map(({ finding_id: id, code, required_record_ids: ids }) => [id, [code, ...[...ids].sort()].join()]));
  const [old, now] = [conclusionsOf(before), conclusionsOf(after)];
  const isSame = (questionId) => {
    const question = questions.find(({ id }) => id === questionId);
    const [was, is] = [before, after].map(({ answers }) => answers[questionId].value);
    return typeof was === typeof is && QUESTION_TYPES[question.type].same(is, was, question);
  };
  return {
    findings: [...new Set([...old.keys(), ...now.keys()])].filter((id) => old.get(id) !== now.get(id)),
    answers: Object.keys(before.answers).filter((id) => !isSame(id)),
  };
}

/** Returns the fixture, key and reference of a scenario with some of its flips applied. */
export function applyFlips({ fixture, key, reference, flips }, flipIds) {
  if (flipIds.length === 0) return { fixture, key, reference };
  const patchesFor = (chosen) => patchesOf(flips).filter((patch) => patch.flip_ids.every((id) => chosen.includes(id)));
  const patchedBy = (chosen) => ({ ...fixture, records: patchRecords(fixture, patchesFor(chosen)) });

  const patched = patchedBy(flipIds);
  const versions = quotesHashes(patched.records) ? versionsQuoted([fixture, ...flipIds.map((id) => patchedBy([id]))]) : new Map();
  const copy = copyWithNewHashes(patched, versions, (text) => text);
  const stamp = (record) => (record.record_sha256 ? record : { ...record, record_sha256: hashRecord(record) });
  const records = mapValues(patched.records, (entries) => entries.map((record) => stamp(copy(record))));

  const newKey = patchesFor(flipIds).reduce(patchKey, key);
  return {
    fixture: { ...fixture, records },
    key: newKey,
    reference: { ...reference, response: shortestResponse(records, newKey) },
  };
}

/**
 * What the hashes in the records stand for, given the published fixture and the fixture after each flip alone.
 * A flip may log a change to a record. A hash of the published content then stands for the version before
 * that change, so the explanation that undoes the most changes is the right one.
 */
function versionsQuoted(fixtures) {
  const versions = new Map();
  for (const [hash, version] of fixtures.flatMap((fixture) => [...versionsByHash(fixture)])) {
    if (version.undo.length > (versions.get(hash)?.undo.length ?? -1)) versions.set(hash, version);
  }
  return versions;
}

/** The records after some patches, without their own hash unless that was wrong on purpose. */
function patchRecords({ identity_keys: identityKeys, records }, patches) {
  const unstamped = mapValues(records, (entries) =>
    entries.map((record) => (record.record_sha256 === hashRecord(record) ? { ...record, record_sha256: null } : record))
  );
  const changes = patches.flatMap((patch) => patch.records?.change ?? []);
  const changed = changes.reduce((all, { path, to }) => replaceAt(all, locate(records, path).place, to), unstamped);

  return patches.reduce((all, { records: { remove = [], add = {} } = {} }) => mapValues(all, (entries, name) => [
    ...entries.filter((record) => !remove.includes(record[identityKeys[name]])),
    ...(add[name] ?? []),
  ]), changed);
}

/** The key after one more patch. */
export function patchKey(key, { key: patch = {} }) {
  const findings = new Map(key.findings.map((finding) => [finding.finding_id, finding]));
  for (const [id, change] of Object.entries(patch.findings ?? {})) {
    if (change === null) findings.delete(id);
    else findings.set(id, { finding_id: id, ...patchFields(findings.get(id), change) });
  }
  const controls = new Map(key.negative_controls.map((control) => [control.record_id, control.why_clean]));
  for (const [id, whyClean] of Object.entries(patch.negative_controls ?? {})) {
    if (whyClean === null) controls.delete(id);
    else controls.set(id, whyClean);
  }
  return {
    ...key,
    findings: [...findings.values()],
    answers: { ...key.answers, ...mapValues(patch.answers ?? {}, (change, id) => patchFields(key.answers[id], change)) },
    permitted_observations: patch.permitted_observations ?? key.permitted_observations,
    negative_controls: [...controls].map(([id, whyClean]) => ({ record_id: id, why_clean: whyClean })),
    isolated_record_ids: patchList(key.isolated_record_ids, patch.isolated_record_ids),
  };
}

/** No field of a finding or an answer holds an object, so an object says what to add to a list and what to remove. */
export const isListPatch = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

const patchFields = (item = {}, change) =>
  ({ ...item, ...mapValues(change, (value, field) => (isListPatch(value) && Array.isArray(item[field]) ? patchList(item[field], value) : value)) });

/** An entry is an ID, or a group of evidence paths, which counts as a whole. */
function patchList(list, { add = [], remove = [] } = {}) {
  const entries = new Map([...list, ...add].map((entry) => [JSON.stringify(entry), entry]));
  for (const entry of remove) entries.delete(JSON.stringify(entry));
  return [...entries.values()];
}

/** The shortest response that satisfies a key: the required records, and the first path of every evidence group. */
function shortestResponse(records, { findings, answers }) {
  const cite = (groups) => groups.map(([path]) => ({ path, value: resolvePath(records, path).value }));
  return {
    findings: findings.map((finding) => ({
      code: finding.code,
      record_ids: finding.required_record_ids,
      evidence: cite(finding.required_evidence),
    })),
    answers: mapValues(answers, (answer) => ({ value: answer.value, evidence: cite(answer.required_evidence) })),
  };
}
