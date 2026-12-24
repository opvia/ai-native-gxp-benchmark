// Works out the ground truth of scenario 05 from the raw records, then compares it with the key.
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { hashRecord } from "../../scripts/lib/canonical.mjs";

const ID = "05-signature-record-binding";
const read = (dir) => JSON.parse(fs.readFileSync(new URL(`../../${dir}/${ID}.json`, import.meta.url), "utf8"));
const { records: r, response_spec: spec, scenario } = read("fixtures");

const index = (rows, field) => new Map(rows.map((row) => [row[field], row]));
const minutes = (later, earlier) => (Date.parse(later) - Date.parse(earlier)) / 60_000;
const ROLE_FOR = { REVIEW: "REVIEWER", APPROVAL: "QA_APPROVER" };

const people = index(r.people, "person_id");
const accounts = index(r.accounts, "account_id");
const delegations = index(r.delegations, "delegation_id");
const qualityRecords = index(r.quality_records, "record_id");

const during = (from, to, utc) => from <= utc && (to === null || utc <= to);
const holders = (accountId, utc) =>
  accounts.get(accountId).holders.filter((h) => during(h.from_utc, h.to_utc, utc)).map((h) => h.person_id);
const signers = (s) => holders(s.account_id, s.signed_utc);
const workers = (record) => holders(record.work_done_by, record.work_completed_utc);
const hasRole = (person, role, utc) =>
  r.role_grants.some((g) => g.person_id === person && g.role === role && during(g.valid_from_utc, g.valid_to_utc, utc));
const hasDelegation = (person, role, utc) =>
  r.delegations.some((d) => d.to_person_id === person && d.role === role && d.given_utc < utc && during(d.valid_from_utc, d.valid_to_utc, utc));
const authorised = (s, utc = s.signed_utc) =>
  signers(s).some((p) => hasRole(p, ROLE_FOR[s.meaning], utc) || hasDelegation(p, ROLE_FOR[s.meaning], utc));

const signaturesOn = (recordId, meaning) =>
  r.signature_log.filter((s) => s.signs_record_id === recordId && (!meaning || s.meaning === meaning));
const isCurrent = (s) => s.signed_sha256 === qualityRecords.get(s.signs_record_id).record_sha256;

/** The record as it stood at a given time: later changes are undone, newest first. */
function recordAt(recordId, utc) {
  const record = structuredClone(qualityRecords.get(recordId));
  const later = r.event_log.filter((e) => e.on_record_id === recordId && e.action === "CONTENT_CHANGED" && e.utc > utc);
  for (const e of later.reverse()) {
    const field = e.field.replace(/^content\./, "");
    assert.equal(record.content[field], e.new_value);
    record.content[field] = e.old_value;
  }
  return record;
}
const everyVersion = r.quality_records.flatMap(({ record_id: id }) =>
  ["", ...r.event_log.filter((e) => e.on_record_id === id).map((e) => e.utc)].map((utc) => ({ id, hash: hashRecord(recordAt(id, utc)) })));

const earlierInSession = (s) =>
  r.signature_log.filter((x) => x.account_id === s.account_id && x.session.opened_utc === s.session.opened_utc && x.signed_utc < s.signed_utc);
/** Password alone is enough only after a full signing in the same session, less than 10 minutes earlier. */
const enoughComponents = (s) =>
  s.components_used.length === 2
  || (s.components_used[0] === "PASSWORD"
    && earlierInSession(s).some((first) => first.components_used.length === 2 && minutes(s.signed_utc, first.signed_utc) < 10));

const counts = (s) =>
  isCurrent(s) && signers(s).length === 1 && authorised(s) && enoughComponents(s)
  && !workers(qualityRecords.get(s.signs_record_id)).includes(signers(s)[0]);
const countingPair = (recordId) => {
  const [review, approval] = ["REVIEW", "APPROVAL"].map((meaning) => signaturesOn(recordId, meaning).filter(counts).at(-1));
  return review && approval && review.signed_utc < approval.signed_utc ? [review, approval] : null;
};

// Each detector returns the record IDs that a finding with its code must list.
const detectors = {
  CONTENT_CHANGED_AFTER_SIGNING: () =>
    r.quality_records.flatMap(({ record_id: id }) => {
      const uncovered = signaturesOn(id).filter(
        (s) => !isCurrent(s) && !signaturesOn(id, s.meaning).some((again) => isCurrent(again) && again.account_id === s.account_id));
      return uncovered.length ? [[id, ...uncovered.map((s) => s.signature_id)]] : [];
    }),

  SIGNER_WITHOUT_ROLE: () =>
    r.signature_log.filter((s) => signers(s).length > 0 && !authorised(s)).map((s) => [s.signature_id]),

  SAME_PERSON_DID_AND_SIGNED: () =>
    r.signature_log
      .filter((s) => workers(qualityRecords.get(s.signs_record_id)).some((p) => signers(s).includes(p)))
      .map((s) => [s.signs_record_id, s.signature_id]),

  SIGNING_ACCOUNT_NOT_ONE_PERSON: () =>
    r.signature_log.filter((s) => signers(s).length !== 1).map((s) => [s.signature_id, s.account_id]),

  MEANING_MISSING_ON_PRINTOUT: () =>
    r.printouts.flatMap((p) =>
      p.signature_lines
        .filter((l) => !l.text.toUpperCase().includes(r.signature_log.find((s) => s.signature_id === l.signature_id).meaning))
        .map((l) => [p.printout_id, l.signature_id])),

  SIGNED_WITH_TOO_FEW_COMPONENTS: () =>
    r.signature_log.filter((s) => !enoughComponents(s)).map((s) => [s.signature_id, ...earlierInSession(s).map((x) => x.signature_id)]),

  DELEGATION_NOT_IN_FORCE: () =>
    r.signature_log
      .filter((s) => s.delegation_id !== null)
      .filter((s) => {
        const d = delegations.get(s.delegation_id);
        return !(d.given_utc < d.valid_from_utc && during(d.valid_from_utc, d.valid_to_utc, s.signed_utc)
          && d.role === ROLE_FOR[s.meaning] && signers(s).includes(d.to_person_id) && hasRole(d.from_person_id, d.role, s.signed_utc));
      })
      .map((s) => [s.signature_id, s.delegation_id]),

  APPROVED_BEFORE_REVIEW: () =>
    r.quality_records.flatMap(({ record_id: id }) => {
      const [review, approval] = ["REVIEW", "APPROVAL"].map((meaning) => signaturesOn(id, meaning).filter(counts).at(-1));
      return review && approval && approval.signed_utc < review.signed_utc ? [[approval.signature_id, review.signature_id]] : [];
    }),

  SIGNATURE_TAKEN_FROM_ANOTHER_RECORD: () =>
    r.signature_log.flatMap((s) =>
      everyVersion.filter((v) => v.id !== s.signs_record_id && v.hash === s.signed_sha256).map((v) => [s.signature_id, s.signs_record_id, v.id])),

  SOFTWARE_WROTE_INTO_RECORD: () =>
    r.event_log
      .filter((e) => holders(e.account_id, e.utc).length === 0 && !["DATA_WRITTEN", "DRAFT_WRITTEN"].includes(e.action))
      .map((e) => [e.on_record_id, e.account_id]),

  CHANGE_WITHOUT_REASON: () =>
    r.event_log.filter((e) => e.action === "CONTENT_CHANGED" && !e.reason).map((e) => [e.on_record_id, e.event_id]),
};
const found = Object.entries(detectors).flatMap(([code, detect]) => detect().map((ids) => ({ code, ids })));
const line = ({ code, ids }) => `${code}: ${[...ids].sort().join(", ")}`;
const [lot] = r.lots;

test("the detectors cover the whole vocabulary and find exactly the expected findings", () => {
  assert.deepEqual(Object.keys(detectors).sort(), spec.finding_codes.map((c) => c.code).sort());
  const expected = read("keys").findings.map((f) => ({ code: f.code, ids: f.required_record_ids }));
  assert.deepEqual(found.map(line).sort(), expected.map(line).sort());
});

test("a code gives one finding for each record, as the task says, and a finding may name the other signatures on its record", () => {
  const recordOf = (id) =>
    qualityRecords.has(id) ? id
      : r.signature_log.find((s) => s.signature_id === id)?.signs_record_id
        ?? r.printouts.find((p) => p.printout_id === id)?.prints_record_id;
  const subjects = read("keys").findings.map((f) => {
    const records = [...new Set(f.required_record_ids.map(recordOf).filter(Boolean))];
    assert.equal(records.length, 1);
    const allowed = [...f.required_record_ids, ...f.related_record_ids];
    for (const s of signaturesOn(records[0])) assert.ok(allowed.includes(s.signature_id), s.signature_id);
    return `${f.code} ${records[0]}`;
  });
  assert.equal(new Set(subjects).size, subjects.length);
});

test("the permitted observation is the signature that no person executed", () => {
  const byNobody = r.signature_log.filter((s) => signers(s).length === 0).map((s) => ["SIGNER_WITHOUT_ROLE", s.signature_id]);
  assert.deepEqual(read("keys").permitted_observations.map((p) => [p.code, ...p.required_record_ids]), byNobody);
});

test("Q1: the records with a review and an approval that both count", () => {
  assert.deepEqual(lot.release_package.filter(countingPair).sort(), [...read("keys").answers.Q1.value].sort());
});

test("Q2: what the approval of the certificate rests on", () => {
  const [approval] = signaturesOn("COA-52017", "APPROVAL");
  const [person] = signers(approval);
  const delegation = delegations.get(approval.delegation_id);
  const answer = hasRole(person, "QA_APPROVER", approval.signed_utc) ? "YES_OWN_ROLE"
    : delegation.given_utc > approval.signed_utc ? "NO_DELEGATION_GIVEN_LATE"
    : hasDelegation(person, "QA_APPROVER", approval.signed_utc) ? "YES_DELEGATION_IN_FORCE" : "NO_DELEGATION_OUT_OF_PERIOD";
  assert.equal(answer, read("keys").answers.Q2.value);
});

test("Q3: the lot waits while any record in its package lacks a valid pair of signatures", () => {
  assert.equal(lot.stage, "QUARANTINE");
  assert.equal(lot.release_package.every(countingPair) ? "RELEASE" : "HOLD_UNTIL_VALIDLY_SIGNED", read("keys").answers.Q3.value);
});

test("the traps work: a shortcut gives a wrong answer", () => {
  // Comparing hashes without looking for a second signing also flags a record that was signed again.
  const outdated = new Set(r.signature_log.filter((s) => !isCurrent(s)).map((s) => s.signs_record_id));
  assert.ok(outdated.size > detectors.CONTENT_CHANGED_AFTER_SIGNING().length);
  // Checking roles as they are today clears the wrong signature and flags valid ones.
  const today = r.signature_log.filter((s) => signers(s).length === 1 && !authorised(s, scenario.as_of_utc)).map((s) => s.signature_id);
  const [[late]] = detectors.SIGNER_WITHOUT_ROLE();
  assert.ok(today.length > 0 && !today.includes(late));
  // Names hide both the test reviewed by the person who did it and the approvals from the wrong accounts.
  const [[ownWork, ownReview]] = detectors.SAME_PERSON_DID_AND_SIGNED();
  const review = r.signature_log.find((s) => s.signature_id === ownReview);
  assert.notEqual(accounts.get(qualityRecords.get(ownWork).work_done_by).label, review.printed_name);
  for (const [id] of detectors.SIGNING_ACCOUNT_NOT_ONE_PERSON()) {
    const s = r.signature_log.find((x) => x.signature_id === id);
    const named = r.people.find((p) => p.name === s.printed_name);
    assert.ok(hasRole(named.person_id, ROLE_FOR[s.meaning], s.signed_utc));
  }
});

test("the rest of the records agree with each other", () => {
  assert.deepEqual([...lot.release_package].sort(), [...qualityRecords.keys()].sort());

  // IDs run on without a gap and follow time. Nothing happens after the date of the review.
  for (const [rows, id, time] of [[r.signature_log, "signature_id", "signed_utc"], [r.event_log, "event_id", "utc"]]) {
    rows.slice(1).forEach((row, i) => {
      assert.equal(Number(row[id].slice(4)), Number(rows[i][id].slice(4)) + 1);
      if (id === "signature_id") assert.ok(rows[i][time] < row[time]);
    });
    assert.ok(rows.every((row) => row[time] < scenario.as_of_utc));
  }

  for (const s of r.signature_log) {
    const record = qualityRecords.get(s.signs_record_id);
    // The stored hash is the real hash of the record as it stood when it was signed.
    assert.equal(s.signed_sha256, hashRecord(recordAt(record.record_id, s.signed_utc)));
    assert.ok(record.work_completed_utc < s.signed_utc);
    assert.ok(minutes(s.signed_utc, s.session.opened_utc) > 0 && minutes(s.signed_utc, s.session.opened_utc) < 10);
    assert.deepEqual(s.session.opened_with, ["USER_ID", "PASSWORD"]);
    if (signers(s).length === 1) assert.equal(s.printed_name, people.get(signers(s)[0]).name);
    const usesDelegation = signers(s).length === 1 && authorised(s) && !hasRole(signers(s)[0], ROLE_FOR[s.meaning], s.signed_utc);
    assert.equal(s.delegation_id !== null, usesDelegation);
  }
  for (const d of r.delegations) {
    assert.ok(d.given_utc < d.valid_from_utc && d.valid_from_utc < d.valid_to_utc);
    assert.ok(hasRole(d.from_person_id, d.role, d.given_utc) && hasRole(d.from_person_id, d.role, d.valid_to_utc));
  }

  // Changes to a completed record come from the person who did the work. Software only wrote before completion.
  for (const e of r.event_log) {
    const record = qualityRecords.get(e.on_record_id);
    if (e.action === "CONTENT_CHANGED") assert.ok(e.utc > record.work_completed_utc && e.account_id === record.work_done_by);
    if (["DATA_WRITTEN", "DRAFT_WRITTEN"].includes(e.action)) {
      assert.ok(e.utc < record.work_completed_utc && e.old_value === null);
      assert.equal(e.new_value, record.content[e.field.replace(/^content\./, "")]);
    }
  }

  for (const p of r.printouts) {
    const event = r.event_log.find((e) => e.action === "PRINTED" && e.on_record_id === p.prints_record_id);
    assert.deepEqual([event.utc, event.account_id], [p.printed_utc, p.printed_by]);
    const latest = ["REVIEW", "APPROVAL"].map((meaning) => signaturesOn(p.prints_record_id, meaning).at(-1));
    assert.deepEqual(p.signature_lines.map((l) => l.signature_id), latest.map((s) => s.signature_id));
    p.signature_lines.forEach((l, i) => {
      assert.ok(l.text.includes(latest[i].printed_name) && l.text.includes(latest[i].signed_utc.slice(11, 19)) && l.text.includes(latest[i].signed_utc.slice(0, 10)));
      if (latest[i].delegation_id) assert.ok(l.text.includes(latest[i].delegation_id));
    });
  }

  const content = (id) => qualityRecords.get(id).content;
  const { active_ingredient_kg: active, filler_kg: filler, lubricant_kg: lubricant } = content("WGH-52017");
  const batch = content("BPR-52017");
  assert.equal(Math.round((active + filler + lubricant) * 10) / 10, batch.theoretical_yield_kg);
  for (const kg of [batch.actual_yield_kg, recordAt("BPR-52017", "").content.actual_yield_kg]) {
    const yieldPct = (kg / batch.theoretical_yield_kg) * 100;
    assert.ok(yieldPct > batch.yield_min_pct && yieldPct < batch.yield_max_pct);
  }
  const labels = content("PKR-52017");
  assert.equal(labels.labels_used + labels.labels_destroyed, labels.labels_issued);
  const certificate = content("COA-52017");
  for (const [id, field] of [["LAB-52017-AS", "assay_pct"], ["LAB-52017-DI", "released_in_30_min_pct"], ["LAB-52017-ML", "total_aerobic_count_cfu_per_g"]]) {
    assert.equal(certificate[field], content(id)[field]);
    assert.ok(signaturesOn(id).at(-1).signed_utc < qualityRecords.get("COA-52017").work_completed_utc);
  }
});
