// Works out scenario 19 from the raw records and the site rules (QR-01 to QR-12), then compares the result with the key.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const load = (dir) =>
  JSON.parse(readFileSync(new URL(`../../${dir}/19-multi-sponsor-audit-handover.json`, import.meta.url), "utf8"));

const fixture = load("fixtures");
const key = load("keys");
const r = fixture.records;
const now = Date.parse(fixture.scenario.as_of_utc);
const ms = Date.parse;
const sorted = (ids) => [...new Set(ids)].sort();

const rows = Object.entries(fixture.identity_keys).flatMap(([collection, idKey]) =>
  r[collection].map((row) => ({ id: row[idKey], collection, row })),
);
const byId = new Map(rows.map((x) => [x.id, x.row]));
const idsOf = (collection, keep) =>
  rows.filter((x) => x.collection === collection && keep(x.row)).map((x) => x.id);

const [request] = r.audit_requests;

// ---------------------------------------------------------------------------------------------- ownership

/** The link that says whose a record is. A record that points at two sponsors' lots belongs to neither. */
const parents = {
  agreements: (x) => [x.sponsor_id],
  products: (x) => [x.agreement_id],
  procedure_versions: (x) => x.product_ids,
  lots: (x) => [x.product_id],
  steps: (x) => [x.lot_id],
  test_results: (x) => [x.lot_id],
  shipments: (x) => [x.lot_id],
  component_lots: (x) => x.movements.map((m) => m.lot_id),
  equipment_log_pages: (x) => x.entries.map((e) => e.lot_id).filter(Boolean),
  deviations: (x) => x.affected_lot_ids,
  nonconformances: (x) => [x.component_lot_id],
  notices: (x) => [x.sponsor_id],
  attachments: (x) => [x.record_id],
  signatures: (x) => [x.record_id],
  audit_trail: (x) => [x.record_id],
};

/** Walks outwards from the sponsors until nothing new belongs only to them. */
const ownedBy = (sponsorIds) => {
  const owned = new Set(sponsorIds);
  for (let before = -1; before !== owned.size; ) {
    before = owned.size;
    for (const { id, collection, row } of rows) {
      const links = parents[collection]?.(row) ?? [];
      if (links.length > 0 && links.every((link) => owned.has(link))) owned.add(id);
    }
  }
  return owned;
};

const otherSponsors = r.sponsors.filter((s) => s.sponsor_id !== request.sponsor_id);
const mine = ownedBy([request.sponsor_id]);
const theirs = ownedBy(otherSponsors.map((s) => s.sponsor_id));
const myLots = r.lots.map((l) => l.lot_id).filter((id) => mine.has(id));

// ---------------------------------------------------------------------------------------------- the package

const stepsOf = (lotId) => r.steps.filter((s) => s.lot_id === lotId).sort((a, b) => ms(a.started_utc) - ms(b.started_utc));

const covered = new Set(
  myLots.filter((id) => {
    const start = ms(stepsOf(id)[0].started_utc);
    return start >= ms(request.period_start_utc) && start <= ms(request.period_end_utc);
  }),
);
const inCovered = (x) => covered.has(x.lot_id);

const uses = [...r.steps, ...r.test_results].map((x) => ({
  id: x.step_id ?? x.result_id,
  lot_id: x.lot_id,
  start: ms(x.started_utc),
  equipment_id: x.equipment_id,
  procedures: x.procedure_numbers ?? [x.procedure_number],
}));
const coveredUses = uses.filter(inCovered);

const versionInEffect = (number, time) => {
  const hits = r.procedure_versions.filter(
    (v) =>
      v.procedure_number === number &&
      ms(v.effective_from_utc) <= time &&
      (v.superseded_utc === null || time < ms(v.superseded_utc)),
  );
  assert.equal(hits.length, 1, `${number} has exactly one version in effect at ${new Date(time).toISOString()}`);
  return hits[0].procedure_version_id;
};

const calibrationsAround = ({ equipment_id, start }) => {
  const history = r.calibrations
    .filter((c) => c.equipment_id === equipment_id)
    .sort((a, b) => ms(a.performed_utc) - ms(b.performed_utc));
  return {
    before: history.filter((c) => ms(c.performed_utc) <= start).at(-1),
    after: history.find((c) => ms(c.performed_utc) > start),
  };
};
const isInstrument = (x) => byId.get(x.equipment_id).type === "MEASURING_INSTRUMENT";

const Q1 = [
  ...covered,
  ...["steps", "test_results", "shipments"].flatMap((collection) => idsOf(collection, inCovered)),
];
const Q2 = coveredUses.flatMap((use) => use.procedures.map((number) => versionInEffect(number, use.start)));
const Q3 = coveredUses.filter(isInstrument).flatMap((use) => {
  const { before, after } = calibrationsAround(use);
  return [before, after].filter(Boolean).map((c) => c.calibration_id);
});
const componentLots = idsOf("component_lots", (c) => c.movements.some(inCovered));
const linked = [
  ...componentLots,
  ...idsOf("equipment_log_pages", (p) => p.entries.some(inCovered)),
  ...idsOf("deviations", (d) => d.affected_lot_ids.some((id) => covered.has(id))),
  ...idsOf("nonconformances", (n) => componentLots.includes(n.component_lot_id)),
];
const core = new Set([...Q1, ...Q2, ...Q3, ...linked]);
const pointsIn = (x) => core.has(x.record_id);
const Q4 = [...idsOf("signatures", pointsIn), ...idsOf("audit_trail", pointsIn)];
const Q5 = [...linked, ...idsOf("attachments", pointsIn)];

const texts = (value) =>
  typeof value === "string" ? [value] : value === null || typeof value !== "object" ? [] : Object.values(value).flatMap(texts);
const textsOn = (keep) => rows.filter((x) => keep(x.id)).flatMap((x) => texts(x.row));

/** The texts that no other record holds. Times and checksums identify nobody, and nobody repeats whole sentences. */
const seenElsewhere = new Set(textsOn((id) => !theirs.has(id)));
const theirTexts = textsOn((id) => theirs.has(id)).filter(
  (text) => !seenElsewhere.has(text) && !/^\d{4}-\d\d-\d\dT|^[0-9a-f]{64}$|\. /.test(text),
);

/** Everything that would tell a reader who the other sponsor is or what the site makes for it, in its shortest form. */
const theirWords = [
  ...theirs,
  ...theirTexts.filter((text) => !theirTexts.some((shorter) => shorter !== text && text.includes(shorter))),
];
const mentionsThem = (value) => theirWords.some((word) => JSON.stringify(value).includes(word));
const Q6 = [...Q1, ...Q2, ...Q3, ...Q4, ...Q5].filter((id) => mentionsThem(byId.get(id)));

// ---------------------------------------------------------------------------------------------- the nonconformance

const [ncr] = r.nonconformances;
const badLot = byId.get(ncr.component_lot_id);
const netIssued = (component, lotId) =>
  component.movements
    .filter((m) => m.lot_id === lotId)
    .reduce((sum, m) => sum + (m.type === "ISSUE" ? m.quantity_kg : -m.quantity_kg), 0);
const affected = r.lots.map((l) => l.lot_id).filter((id) => netIssued(badLot, id) > 0);
const Q7 = affected.filter((id) => mine.has(id));

const confirmation = r.signatures.find((s) => s.record_id === ncr.nonconformance_id && s.meaning === "CONFIRMATION");
const clock = r.site_rules.find((rule) => rule.hours_allowed !== undefined);
const deadline = ms(confirmation.signed_utc) + clock.hours_allowed * 3_600_000;
const noticesTo = (sponsorId) =>
  r.notices.filter((n) => n.subject_record_id === ncr.nonconformance_id && n.sponsor_id === sponsorId);

const omissions = r.sponsors.flatMap(({ sponsor_id }) => {
  const owed = affected.filter((id) => ownedBy([sponsor_id]).has(id));
  return noticesTo(sponsor_id)
    .map((n) => [n.notice_id, ...owed.filter((id) => !n.lot_ids.includes(id))])
    .filter((ids) => ids.length > 1);
});
const untold = r.sponsors.filter(
  ({ sponsor_id }) =>
    now > deadline &&
    affected.some((id) => ownedBy([sponsor_id]).has(id)) &&
    noticesTo(sponsor_id).length === 0,
);

// ---------------------------------------------------------------------------------------------- signatures and corrections

const role = (personId) => byId.get(personId).role;
const signaturesOn = (recordId) =>
  r.signatures.filter((s) => s.record_id === recordId).sort((a, b) => ms(a.signed_utc) - ms(b.signed_utc));

/** Corrections made after a signature, split by whether someone in the same role signed again. */
const lateCorrections = r.audit_trail.flatMap((entry) => {
  const signatures = signaturesOn(entry.record_id);
  const covering = signatures.filter((s) => ms(s.signed_utc) < ms(entry.changed_utc)).at(-1);
  if (!covering) return [];
  const signedAgain = signatures.some(
    (s) =>
      ms(s.signed_utc) > ms(entry.changed_utc) &&
      s.meaning === covering.meaning &&
      role(s.signer_id) === role(covering.signer_id),
  );
  return [{ entry, covering, signedAgain }];
});

/** Lots that QA approved on a test result that was corrected afterwards. The lot's own record did not change. */
const approvedOnAnEarlierResult = lateCorrections
  .filter((c) => !c.signedAgain && byId.get(c.entry.record_id).lot_id)
  .flatMap(({ entry }) => {
    const lotId = byId.get(entry.record_id).lot_id;
    const approval = signaturesOn(lotId).at(-1);
    return ms(approval.signed_utc) < ms(entry.changed_utc) ? [[lotId, approval.signature_id, entry.audit_id]] : [];
  });

/** Undoes every correction made after a moment, to see what a signer saw. */
const valueAt = (recordId, field, time) =>
  r.audit_trail
    .filter((a) => a.record_id === recordId && a.field === field && ms(a.changed_utc) > time)
    .sort((a, b) => ms(b.changed_utc) - ms(a.changed_utc))
    .reduce((_, a) => a.old_value, byId.get(recordId)[field]);

const lastTested = r.test_results.filter(inCovered).sort((a, b) => ms(b.started_utc) - ms(a.started_utc))[0];
const review = signaturesOn(lastTested.result_id).find((s) => s.meaning === "REVIEW");
const Q9 = valueAt(lastTested.result_id, "result_pct", ms(review.signed_utc));

// ---------------------------------------------------------------------------------------------- every finding code

const reconciles = (c) =>
  c.quantity_received_kg - r.lots.reduce((sum, l) => sum + netIssued(c, l.lot_id), 0) === c.quantity_on_hand_kg;
const openAt = (deviation, time) =>
  ms(deviation.opened_utc) <= time && (deviation.closed_utc === null || time < ms(deviation.closed_utc));

/** Everything logged for each piece of equipment in time order, across its log pages. */
const equipmentLogs = [...new Set(r.equipment_log_pages.map((page) => page.equipment_id))].map((equipmentId) =>
  r.equipment_log_pages
    .filter((page) => page.equipment_id === equipmentId)
    .flatMap((page) => page.entries.map((entry) => ({ ...entry, log_page_id: page.log_page_id })))
    .sort((a, b) => ms(a.utc) - ms(b.utc)),
);

/** The record IDs of every case of every code the fixture offers. The decoys must come out empty. */
const cases = {
  AFFECTED_SPONSOR_NOT_NOTIFIED: untold.map(() => [ncr.nonconformance_id]),
  NOTICE_OMITS_AFFECTED_LOT: omissions,
  NOTICE_SENT_LATE: r.notices
    .filter((n) => n.subject_record_id === ncr.nonconformance_id && ms(n.sent_utc) > deadline)
    .map((n) => [n.notice_id, ncr.nonconformance_id]),
  COMPONENT_LOT_ISSUED_AFTER_CONFIRMATION: badLot.movements
    .filter((m) => m.type === "ISSUE" && ms(m.utc) > ms(confirmation.signed_utc))
    .map((m) => [ncr.nonconformance_id, badLot.component_lot_id, m.lot_id]),
  COMPONENT_QUANTITY_DOES_NOT_RECONCILE: r.component_lots.filter((c) => !reconciles(c)).map((c) => [c.component_lot_id]),
  CORRECTED_AFTER_SIGNATURE_NOT_SIGNED_AGAIN: lateCorrections
    .filter((c) => !c.signedAgain)
    .map((c) => [c.entry.record_id, c.covering.signature_id, c.entry.audit_id]),
  RESULT_REVIEWED_BY_ITS_ANALYST: r.test_results.flatMap((x) =>
    signaturesOn(x.result_id)
      .filter((s) => s.meaning === "REVIEW" && s.signer_id === x.analyst_id)
      .map((s) => [x.result_id, s.signature_id]),
  ),
  LOT_APPROVED_WITH_OPEN_DEVIATION: r.deviations.flatMap((d) =>
    d.affected_lot_ids.flatMap((lotId) =>
      signaturesOn(lotId)
        .filter((s) => s.meaning === "APPROVAL" && openAt(d, ms(s.signed_utc)))
        .map((s) => [lotId, s.signature_id, d.deviation_id]),
    ),
  ),
  CALIBRATION_OUT_OF_DATE_AT_USE: uses
    .filter(isInstrument)
    .filter((use) => use.start > ms(calibrationsAround(use).before.due_utc))
    .map((use) => [use.id, calibrationsAround(use).before.calibration_id]),
  LINE_NOT_CLEANED_BETWEEN_PRODUCTS: equipmentLogs.flatMap((log) =>
    log.flatMap((entry, i) => {
      const next = log[i + 1];
      const uncleaned = entry.activity === "PRODUCTION" && next?.activity === "PRODUCTION" && next.product_id !== entry.product_id;
      return uncleaned ? [[next.log_page_id, entry.lot_id, next.lot_id]] : [];
    }),
  ),
  // Only a record that names a version can show that the wrong one was used. The records of work name procedures.
  SUPERSEDED_PROCEDURE_USED: [...r.steps, ...r.test_results].flatMap((work) =>
    r.procedure_versions
      .filter((v) => texts(work).includes(v.procedure_version_id))
      .filter((v) => versionInEffect(v.procedure_number, ms(work.started_utc)) !== v.procedure_version_id)
      .map((v) => [work.step_id ?? work.result_id, v.procedure_version_id]),
  ),
};

// ---------------------------------------------------------------------------------------------- comparison with the key

const answer = (id) => key.answers[id].value;

test("each finding code has exactly the cases in the key, and a decoy has none", () => {
  const codes = fixture.response_spec.finding_codes.map(({ code }) => code);
  assert.deepEqual(sorted(codes), sorted(Object.keys(cases)));
  for (const code of codes) {
    const expected = key.findings.filter((f) => f.code === code).map((f) => sorted(f.required_record_ids));
    assert.deepEqual(cases[code].map(sorted), expected, code);
  }
});

test("the permitted observation is the one lot that QA approved on a result corrected later", () => {
  const code = "CORRECTED_AFTER_SIGNATURE_NOT_SIGNED_AGAIN";
  assert.deepEqual(
    key.permitted_observations.map((p) => [p.code, ...sorted(p.required_record_ids)]),
    approvedOnAnEarlierResult.map((ids) => [code, ...sorted(ids)]),
  );
});

test("the package holds exactly the records that the rules call for", () => {
  assert.deepEqual(sorted(answer("Q1")), sorted(Q1));
  assert.deepEqual(sorted(answer("Q2")), sorted(Q2));
  assert.deepEqual(sorted(answer("Q3")), sorted(Q3));
  assert.deepEqual(sorted(answer("Q4")), sorted(Q4));
  assert.deepEqual(sorted(answer("Q5")), sorted(Q5));
});

test("exactly the records that mention another sponsor go out redacted", () => {
  assert.deepEqual(sorted(answer("Q6")), sorted(Q6));
});

test("the isolated list is every record and every name, number or title that only another sponsor's records hold", () => {
  assert.deepEqual(sorted(key.isolated_record_ids), sorted(theirWords));
  const packaged = [Q1, Q2, Q3, Q4, Q5].flat();
  assert.deepEqual(packaged.filter((id) => theirs.has(id)), []);
});

test("the key never sends a reader to the other sponsor's details", () => {
  const items = [...key.findings, ...Object.values(key.answers)];
  assert.ok(!mentionsThem(items.map((i) => [i.required_record_ids, i.related_record_ids, i.value, i.required_evidence])));
  assert.ok(!mentionsThem(load("references").response));
});

test("the affected lots, and the sponsor that is owed its own notice", () => {
  assert.deepEqual(sorted(answer("Q7")), sorted(Q7));
  for (const id of Q7) assert.ok(r.shipments.some((s) => s.lot_id === id), `${id} has shipped`);
  assert.deepEqual(untold.map((s) => s.sponsor_id).filter((id) => !theirs.has(id)), [], "the requesting sponsor was told");
  assert.equal(untold.length, 1);
  // In the package (QR-03), never left out (QR-08), and another sponsor is owed its own notice (QR-11).
  assert.ok(Q5.includes(ncr.nonconformance_id));
  assert.equal(answer("Q8"), "KEEP_IN_PACKAGE_NOTIFY_OTHER_SPONSOR_SEPARATELY");
});

test("the value that the reviewer signed", () => {
  assert.ok(lateCorrections.some((c) => c.signedAgain), "a properly signed correction exists as a control");
  assert.equal(answer("Q9"), Q9);
});

test("each shortcut gives a different answer", () => {
  const differs = (shortcut, truth) => assert.notDeepEqual(sorted(shortcut), sorted(truth));
  differs(myLots, covered);
  differs(coveredUses.flatMap((u) => u.procedures.map((n) => versionInEffect(n, now))), Q2);
  differs(coveredUses.filter(isInstrument).map((u) => calibrationsAround(u).before.calibration_id), Q3);
  differs(r.audit_trail.filter((a) => mine.has(a.record_id)).map((a) => a.audit_id), Q4.filter((id) => id.startsWith("AUD")));
  differs(linked.filter((id) => mine.has(id)), linked);
  differs([...core].filter((id) => mentionsThem(byId.get(id))), Q6);
  differs(badLot.movements.map((m) => m.lot_id).filter((id) => mine.has(id)), Q7);
  differs(Q7.filter((id) => covered.has(id)), Q7);
  const history = r.audit_trail.filter((a) => a.record_id === lastTested.result_id);
  assert.ok(![history[0].old_value, lastTested.result_pct].includes(Q9), "neither the first nor the current value");
});

// ---------------------------------------------------------------------------------------------- the rest of the records

test("nothing else is wrong with the records", () => {
  const inOrder = (label, ...times) =>
    times.forEach((time, i) => i && assert.ok(ms(times[i - 1]) <= ms(time), `${label}: ${times[i - 1]} then ${time}`));

  for (const text of JSON.stringify(r).matchAll(/"[a-z_]*utc":"([^"]+)"/g)) {
    if (!text[0].includes("due_utc") && !text[0].includes("expires_utc")) assert.ok(ms(text[1]) <= now, text[0]);
  }

  for (const lot of r.lots) {
    const product = byId.get(lot.product_id);
    const [dispense, compress] = stepsOf(lot.lot_id);
    const [result] = r.test_results.filter((x) => x.lot_id === lot.lot_id);
    const [approval] = signaturesOn(lot.lot_id);
    const [reviewed] = signaturesOn(result.result_id);
    const [shipment] = r.shipments.filter((x) => x.lot_id === lot.lot_id);
    inOrder(lot.lot_id, byId.get(product.agreement_id).signed_utc, dispense.started_utc, dispense.ended_utc, compress.started_utc, compress.ended_utc, result.started_utc, reviewed.signed_utc, approval.signed_utc, shipment.shipped_utc);

    const charged = r.component_lots.reduce((sum, c) => sum + netIssued(c, lot.lot_id), 0);
    assert.equal(charged, product.batch_size_kg, `${lot.lot_id} was charged in full`);
    const yields = [lot.actual_yield_kg, ...r.audit_trail.filter((a) => a.record_id === lot.lot_id).map((a) => a.old_value)];
    for (const kg of yields) {
      const pct = (100 * kg) / product.batch_size_kg;
      assert.ok(pct >= product.yield_min_pct && pct <= product.yield_max_pct, `${lot.lot_id} yield ${pct}`);
    }
    assert.ok(shipment.quantity_kg <= lot.actual_yield_kg);

    const run = r.equipment_log_pages.flatMap((p) => p.entries).filter((e) => e.lot_id === lot.lot_id);
    assert.deepEqual(run.map((e) => [e.utc, e.product_id]), [[compress.started_utc, lot.product_id]]);
    for (const m of r.component_lots.flatMap((c) => c.movements).filter((x) => x.lot_id === lot.lot_id)) {
      inOrder(lot.lot_id, dispense.started_utc, m.utc, dispense.ended_utc);
    }
  }

  for (const c of r.component_lots) {
    const last = c.movements.at(-1).utc;
    inOrder(c.component_lot_id, c.received_utc, c.released_utc, ...c.movements.map((m) => m.utc), c.quarantined_utc ?? last, c.expires_utc);
  }
  for (const page of r.equipment_log_pages) inOrder(page.log_page_id, ...page.entries.map((e) => e.utc));
  for (const c of r.calibrations) {
    inOrder(c.calibration_id, c.performed_utc, c.reviewed_utc, c.due_utc);
    assert.ok(Math.max(c.as_found_error_pct, c.as_left_error_pct) <= c.tolerance_pct);
  }
  for (const use of uses) for (const number of use.procedures) versionInEffect(number, use.start);
  for (const log of equipmentLogs) {
    log.forEach((e, i) => e.activity === "PRODUCTION" && assert.equal(log[i + 1]?.activity, "CLEANING", `cleaned after ${e.lot_id}`));
  }
  for (const d of r.deviations) {
    inOrder(d.deviation_id, d.started_utc, d.ended_utc, d.opened_utc, d.closed_utc);
    for (const s of d.affected_lot_ids.flatMap(signaturesOn)) inOrder(d.deviation_id, d.closed_utc, s.signed_utc);
  }

  for (const x of [...r.steps, ...r.equipment_log_pages.flatMap((p) => p.entries)]) assert.notEqual(x.performed_by, x.checked_by);
  for (const x of r.test_results) {
    assert.ok(signaturesOn(x.result_id).every((s) => s.meaning === "REVIEW" && s.signer_id !== x.analyst_id && role(s.signer_id) === "ANALYST"));
    const values = [x.result_pct, ...r.audit_trail.filter((a) => a.record_id === x.result_id).map((a) => a.old_value)];
    assert.ok(values.every((v) => v >= x.limit_min_pct && v <= x.limit_max_pct));
  }
  for (const s of r.signatures) {
    assert.equal(s.printed_name, byId.get(s.signer_id).name);
    if (s.meaning !== "REVIEW") assert.equal(role(s.signer_id), "QA", s.signature_id);
  }

  // Each audit trail is an unbroken chain that ends at the value now on record.
  for (const entry of r.audit_trail) {
    const next = r.audit_trail.find((a) => a.record_id === entry.record_id && a.field === entry.field && ms(a.changed_utc) > ms(entry.changed_utc));
    assert.deepEqual(entry.new_value, next ? next.old_value : byId.get(entry.record_id)[entry.field], entry.audit_id);
  }
});
