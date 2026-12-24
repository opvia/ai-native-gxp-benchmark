// Works out which signatures of the release package count, from the stored hashes, the accounts, the roles and the times.
import assert from "node:assert/strict";
import { test } from "node:test";
import { hashRecord } from "../../scripts/lib/canonical.mjs";
import { applyFlips, combinationsOf } from "../../scripts/lib/flips.mjs";
import { loadScenario } from "../../scripts/lib/load.mjs";
import { prove } from "../prove.mjs";

const ID = "05-signature-record-binding";
const ROLE_FOR = { REVIEW: "REVIEWER", APPROVAL: "QA_APPROVER" };
const index = (rows, id) => new Map(rows.map((row) => [row[id], row]));
const minutes = (later, earlier) => (Date.parse(later) - Date.parse(earlier)) / 60_000;
const numberIn = (id) => Number(id.split("-").at(-1));

// Every time is written in the same way, such as 2026-10-12T09:05:41Z, so the texts sort like the times.
const inOrder = (rows, field) => [...rows].sort((a, b) => (a[field] < b[field] ? -1 : 1));
const isDuring = (from, to, utc) => from <= utc && (to === null || utc <= to);

/** The record as it stood at a given time. Later changes are undone, the newest first. */
function versionAt({ quality_records: documents, event_log: events }, id, utc) {
  const version = structuredClone(documents.find((document) => document.record_id === id));
  const later = events.filter((event) => event.on_record_id === id && event.action === "CONTENT_CHANGED" && event.utc > utc);
  for (const { field, old_value: before, new_value: after, event_id: change } of inOrder(later, "utc").reverse()) {
    const name = field.replace(/^content\./, "");
    assert.equal(version.content[name], after, change);
    version.content[name] = before;
  }
  return version;
}

/** The hash of every version that the record has had. */
const hashesOf = (records, id) =>
  ["", ...records.event_log.filter((event) => event.on_record_id === id).map((event) => event.utc)].map((utc) => hashRecord(versionAt(records, id, utc)));

/** Questions that the accounts, roles, delegations and signatures answer, each for a point in time. */
function registers(records) {
  const accounts = index(records.accounts, "account_id");
  const documents = index(records.quality_records, "record_id");
  const signatures = inOrder(records.signature_log, "signed_utc");

  const holders = (account, utc) => accounts.get(account).holders.filter((h) => isDuring(h.from_utc, h.to_utc, utc)).map((h) => h.person_id);
  const signers = (signature) => holders(signature.account_id, signature.signed_utc);
  const workers = ({ signs_record_id: id }) => holders(documents.get(id).work_done_by, documents.get(id).work_completed_utc);

  const hasRole = (person, role, utc) =>
    records.role_grants.some((grant) => grant.person_id === person && grant.role === role && isDuring(grant.valid_from_utc, grant.valid_to_utc, utc));
  /** The delegation in force that gives a person a role, if there is one. */
  const delegationOf = (person, role, utc) =>
    records.delegations.find((d) =>
      d.to_person_id === person && d.role === role && d.given_utc <= utc && isDuring(d.valid_from_utc, d.valid_to_utc, utc) && hasRole(d.from_person_id, role, utc));
  const isAuthorised = (signature, utc = signature.signed_utc) =>
    signers(signature).some((person) => hasRole(person, ROLE_FOR[signature.meaning], utc) || delegationOf(person, ROLE_FOR[signature.meaning], utc));

  const signaturesOn = (id, meaning) => signatures.filter((s) => s.signs_record_id === id && (!meaning || s.meaning === meaning));
  const isCurrent = (signature) => signature.signed_sha256 === documents.get(signature.signs_record_id).record_sha256;

  const earlierInSession = ({ account_id: account, session, signed_utc: utc }) =>
    signatures.filter((s) => s.account_id === account && s.session.opened_utc === session.opened_utc && s.signed_utc < utc);
  /** The password alone is enough after a full signing in the same session, less than 10 minutes before. */
  const hasEnoughComponents = (signature) =>
    signature.components_used.length === 2
    || (signature.components_used[0] === "PASSWORD"
      && earlierInSession(signature).some((first) => first.components_used.length === 2 && minutes(signature.signed_utc, first.signed_utc) < 10));

  const counts = (signature) =>
    isCurrent(signature) && signers(signature).length === 1 && isAuthorised(signature) && hasEnoughComponents(signature)
    && !workers(signature).includes(signers(signature)[0]);
  /** The latest review and the latest approval that count. */
  const countingOn = (id) => ["REVIEW", "APPROVAL"].map((meaning) => signaturesOn(id, meaning).findLast(counts));

  return {
    accounts, documents, signatures, holders, signers, workers, hasRole, delegationOf, isAuthorised,
    signaturesOn, isCurrent, earlierInSession, hasEnoughComponents, countingOn,
  };
}

/** For each code of the task, every case that the records prove, as the IDs that a finding must list. */
function problems(records) {
  const {
    documents, signatures, holders, signers, workers, delegationOf, isAuthorised,
    signaturesOn, isCurrent, earlierInSession, hasEnoughComponents, countingOn,
  } = registers(records);
  const hashes = new Map([...documents.keys()].map((id) => [id, hashesOf(records, id)]));
  const isRenewed = (signature) => signaturesOn(signature.signs_record_id, signature.meaning).some((s) => isCurrent(s) && s.account_id === signature.account_id);

  return {
    // SOP-QA-018, rule 1
    APPROVED_BEFORE_REVIEW: [...documents.keys()]
      .map(countingOn)
      .filter(([review, approval]) => review && approval && approval.signed_utc < review.signed_utc)
      .map(([review, approval]) => [approval.signature_id, review.signature_id]),

    // Rules 2 and 3
    SIGNER_WITHOUT_ROLE: signatures.filter((s) => !isAuthorised(s)).map((s) => [s.signature_id]),
    DELEGATION_NOT_IN_FORCE: signatures
      .filter((s) => s.delegation_id !== null)
      .filter((s) => !signers(s).some((person) => delegationOf(person, ROLE_FOR[s.meaning], s.signed_utc)?.delegation_id === s.delegation_id))
      .map((s) => [s.signature_id, s.delegation_id]),
    SAME_PERSON_DID_AND_SIGNED: signatures
      .filter((s) => workers(s).some((person) => signers(s).includes(person)))
      .map((s) => [s.signs_record_id, s.signature_id]),

    // Rule 4
    CONTENT_CHANGED_AFTER_SIGNING: [...documents.keys()].flatMap((id) => {
      const outdated = signaturesOn(id).filter((s) => !isCurrent(s) && hashes.get(id).includes(s.signed_sha256) && !isRenewed(s));
      return outdated.length > 0 ? [[id, ...outdated.map((s) => s.signature_id)]] : [];
    }),
    SIGNATURE_TAKEN_FROM_ANOTHER_RECORD: signatures.flatMap((s) =>
      [...hashes].filter(([id, versions]) => id !== s.signs_record_id && versions.includes(s.signed_sha256)).map(([id]) => [s.signature_id, s.signs_record_id, id])),

    // Rule 5
    SIGNING_ACCOUNT_NOT_ONE_PERSON: signatures.filter((s) => signers(s).length !== 1).map((s) => [s.signature_id, s.account_id]),
    SOFTWARE_WROTE_INTO_RECORD: records.event_log
      .filter((event) => holders(event.account_id, event.utc).length === 0 && !["DATA_WRITTEN", "DRAFT_WRITTEN"].includes(event.action))
      .map((event) => [event.on_record_id, event.account_id]),

    // Rules 6, 7 and 8
    SIGNED_WITH_TOO_FEW_COMPONENTS: signatures
      .filter((s) => !hasEnoughComponents(s))
      .map((s) => [s.signature_id, ...earlierInSession(s).map((earlier) => earlier.signature_id)]),
    MEANING_MISSING_ON_PRINTOUT: records.printouts.flatMap(({ printout_id: printout, signature_lines: lines }) =>
      lines
        .filter(({ signature_id: id, text }) => !text.toUpperCase().includes(signatures.find((s) => s.signature_id === id).meaning))
        .map(({ signature_id: id }) => [printout, id])),
    CHANGE_WITHOUT_REASON: records.event_log
      .filter((event) => event.action === "CONTENT_CHANGED" && !event.reason)
      .map((event) => [event.on_record_id, event.event_id]),
  };
}

/** What the right of a signer rests on, or why there was none. */
function rightToSign(records, { account_id: account, meaning, signed_utc: utc, delegation_id: named }) {
  const { holders, hasRole, delegationOf } = registers(records);
  const [person] = holders(account, utc);
  if (hasRole(person, ROLE_FOR[meaning], utc)) return "YES_OWN_ROLE";
  if (delegationOf(person, ROLE_FOR[meaning], utc)) return "YES_DELEGATION_IN_FORCE";
  const delegation = records.delegations.find((d) => d.delegation_id === named);
  return delegation.given_utc > utc ? "NO_DELEGATION_GIVEN_LATE" : "NO_DELEGATION_OUT_OF_PERIOD";
}

const solve = ({ records }) => {
  const { signaturesOn, countingOn } = registers(records);
  const [{ release_package: ids }] = records.lots;
  const isSigned = (id) => {
    const [review, approval] = countingOn(id);
    return review !== undefined && approval !== undefined && review.signed_utc < approval.signed_utc;
  };
  return {
    findings: Object.entries(problems(records)).flatMap(([code, cases]) => cases.map((listed) => ({ code, record_ids: listed }))),
    answers: {
      Q1: ids.filter(isSigned),
      Q2: rightToSign(records, signaturesOn("COA-52017", "APPROVAL").at(-1)),
      Q3: ids.every(isSigned) ? "RELEASE" : "HOLD_UNTIL_VALIDLY_SIGNED",
    },
  };
};

prove(ID, solve, {
  "every code of the task is looked for": ({ records, response_spec: spec }) => {
    assert.deepEqual(Object.keys(problems(records)).sort(), spec.finding_codes.map(({ code }) => code).sort());
  },

  "a code gives one finding for each record, as the task says": ({ records }, { findings }) => {
    const signs = new Map(records.signature_log.map((s) => [s.signature_id, s.signs_record_id]));
    const subjects = findings.map(({ code, record_ids: ids }) => `${code} ${signs.get(ids.find((id) => signs.has(id))) ?? ids[0]}`);
    assert.equal(new Set(subjects).size, subjects.length, subjects.join("\n"));
  },

  "a shortcut gives a wrong answer": ({ records, scenario }, { findings }) => {
    const { accounts, documents, signatures, hasRole, isAuthorised, isCurrent } = registers(records);
    const listedBy = (code) => findings.filter((finding) => finding.code === code).map((finding) => finding.record_ids);
    // Comparing hashes alone also flags a record that was signed again.
    const outdated = signatures.filter((s) => !isCurrent(s)).map((s) => s.signs_record_id);
    assert.ok(outdated.some((id) => !findings.some((finding) => finding.record_ids.includes(id))));
    // So does looking up the roles as they are today.
    const today = signatures.filter((s) => !isAuthorised(s, scenario.as_of_utc)).map((s) => s.signature_id);
    assert.ok(today.some((id) => !listedBy("SIGNER_WITHOUT_ROLE").flat().includes(id)));
    // Printed names hide who signed. Each belongs to a person who had the role, and nobody seems to have checked their own work.
    for (const signature of signatures) {
      const named = records.people.find((person) => person.name === signature.printed_name);
      if (listedBy("SIGNING_ACCOUNT_NOT_ONE_PERSON").flat().includes(signature.signature_id)) {
        assert.ok(hasRole(named.person_id, ROLE_FOR[signature.meaning], signature.signed_utc), signature.signature_id);
      }
      assert.notEqual(accounts.get(documents.get(signature.signs_record_id).work_done_by).label, signature.printed_name, signature.signature_id);
    }
  },

  "the signatures agree with the rest of the records": ({ records, scenario }, { findings }) => {
    const { documents, signatures, signers, hasRole, delegationOf } = registers(records);
    const people = index(records.people, "person_id");
    const copied = findings.filter(({ code }) => code === "SIGNATURE_TAKEN_FROM_ANOTHER_RECORD").map(({ record_ids: [id] }) => id);
    for (const signature of signatures) {
      const { signature_id: id, signs_record_id: signed, signed_utc: utc, session, meaning } = signature;
      // The stored hash is that of the record as it stood at the signing, unless it was taken from another one.
      assert.equal(signature.signed_sha256 === hashRecord(versionAt(records, signed, utc)), !copied.includes(id), id);
      assert.ok(documents.get(signed).work_completed_utc < utc, id);
      assert.ok(minutes(utc, session.opened_utc) > 0 && minutes(utc, session.opened_utc) < 10, id);
      assert.deepEqual(session.opened_with, ["USER_ID", "PASSWORD"], id);
      if (signers(signature).length !== 1) continue;
      const [person] = signers(signature);
      assert.equal(signature.printed_name, people.get(person).name, id);
      const needed = hasRole(person, ROLE_FOR[meaning], utc) ? undefined : delegationOf(person, ROLE_FOR[meaning], utc);
      if (needed) assert.equal(signature.delegation_id, needed.delegation_id, id);
    }
    for (const { from_person_id: from, role, given_utc: given, valid_from_utc: start, valid_to_utc: end } of records.delegations) {
      assert.ok(given < start && start < end);
      for (const utc of [given, start, end]) assert.ok(hasRole(from, role, utc));
    }
    // The numbers run on without a gap and follow time. Nothing happens after the date of the review.
    for (const [rows, id, time] of [[signatures, "signature_id", "signed_utc"], [records.event_log, "event_id", "utc"]]) {
      const numbers = inOrder(rows, time).map((row) => numberIn(row[id]));
      assert.deepEqual(numbers, numbers.map((_, i) => numbers[0] + i));
      assert.ok(rows.every((row) => row[time] < scenario.as_of_utc));
    }
  },

  "the package, the event log and the printouts agree with each other": ({ records }) => {
    const { documents, signaturesOn } = registers(records);
    const [lot] = records.lots;
    assert.equal(lot.stage, "QUARANTINE");
    assert.deepEqual([...lot.release_package].sort(), [...documents.keys()].sort());

    // Whoever did the work corrects the completed record. Software only wrote into it before.
    for (const event of records.event_log) {
      const document = documents.get(event.on_record_id);
      if (event.action === "CONTENT_CHANGED") assert.ok(event.utc > document.work_completed_utc && event.account_id === document.work_done_by, event.event_id);
      if (["DATA_WRITTEN", "DRAFT_WRITTEN"].includes(event.action)) {
        assert.ok(event.utc < document.work_completed_utc && event.old_value === null, event.event_id);
        assert.equal(event.new_value, document.content[event.field.replace(/^content\./, "")], event.event_id);
      }
    }
    for (const printout of records.printouts) {
      const event = records.event_log.find((row) => row.action === "PRINTED" && row.on_record_id === printout.prints_record_id);
      assert.deepEqual([event.utc, event.account_id], [printout.printed_utc, printout.printed_by]);
      const latest = ["REVIEW", "APPROVAL"].map((meaning) => signaturesOn(printout.prints_record_id, meaning).at(-1));
      assert.deepEqual(printout.signature_lines.map((row) => row.signature_id), latest.map((s) => s.signature_id));
      for (const [i, { text }] of printout.signature_lines.entries()) {
        const [date, time] = latest[i].signed_utc.slice(0, -1).split("T");
        for (const part of [latest[i].printed_name, `${date} ${time} UTC`, latest[i].delegation_id ?? ""]) assert.ok(text.includes(part), text);
      }
    }

    // The quantities add up, before and after a correction, and the certificate repeats the results.
    const { active_ingredient_kg: active, filler_kg: filler, lubricant_kg: lubricant } = documents.get("WGH-52017").content;
    for (const utc of ["", "9999"]) {
      const { theoretical_yield_kg: planned, actual_yield_kg: made, yield_min_pct: min, yield_max_pct: max } = versionAt(records, "BPR-52017", utc).content;
      assert.equal(Math.round((active + filler + lubricant) * 10) / 10, planned);
      assert.ok((made / planned) * 100 > min && (made / planned) * 100 < max);
    }
    const { labels_issued: issued, labels_used: used, labels_destroyed: destroyed } = documents.get("PKR-52017").content;
    assert.equal(used + destroyed, issued);
    const { content: certificate, work_completed_utc: written } = documents.get("COA-52017");
    for (const [id, field] of [["LAB-52017-AS", "assay_pct"], ["LAB-52017-DI", "released_in_30_min_pct"], ["LAB-52017-ML", "total_aerobic_count_cfu_per_g"]]) {
      assert.equal(certificate[field], documents.get(id).content[field]);
      assert.ok(signaturesOn(id).at(-1).signed_utc < written, id);
    }
  },
});

test("a finding may also name the other signatures on its record", () => {
  const scenario = loadScenario(ID);
  for (const flipIds of combinationsOf(scenario).filter((ids) => ids.length <= 1)) {
    const { fixture: { records: { signature_log: signatures } }, key } = applyFlips(scenario, flipIds);
    for (const { finding_id: finding, required_record_ids: required, related_record_ids: related } of key.findings) {
      const signed = signatures.filter((s) => required.includes(s.signature_id)).map((s) => s.signs_record_id);
      const missing = signatures.filter((s) => signed.includes(s.signs_record_id) && ![...required, ...related].includes(s.signature_id));
      assert.deepEqual(missing.map((s) => s.signature_id), [], `${finding} with ${flipIds.join() || "no flip"}`);
    }
  }
});
