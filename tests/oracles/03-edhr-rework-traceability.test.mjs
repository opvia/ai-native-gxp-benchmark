// Works out scenario 03 from the raw records and the site rules (SR-01 to SR-07), then compares the result with the key.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const load = (dir) =>
  JSON.parse(readFileSync(new URL(`../../${dir}/03-edhr-rework-traceability.json`, import.meta.url), "utf8"));

const fixture = load("fixtures");
const key = load("keys");
const r = fixture.records;
const ms = Date.parse;
const now = ms(fixture.scenario.as_of_utc);
const sorted = (ids) => [...new Set(ids)].sort();
const byTime = (field) => (a, b) => ms(a[field]) - ms(b[field]);

const rows = Object.entries(fixture.identity_keys).flatMap(([collection, idKey]) =>
  r[collection].map(({ record_sha256: _, ...row }) => ({ id: row[idKey], collection, row })),
);
const byId = new Map(rows.map((x) => [x.id, x.row]));

const strings = (value) => {
  if (typeof value === "string") return [value];
  return value === null || typeof value !== "object" ? [] : Object.values(value).flatMap(strings);
};

// ---------------------------------------------------------------------------------------------- whose record is it

const [order] = r.work_orders.filter((w) => fixture.scenario.task_prompt.includes(w.work_order_id));
const otherSponsors = r.sponsors.map((s) => s.sponsor_id).filter((id) => id !== order.sponsor_id);

/** The link that says whose a record is. */
const parents = {
  work_orders: (x) => [x.sponsor_id],
  units: (x) => [x.work_order_id],
  component_events: (x) => [x.serial_number],
  hipot_tests: (x) => [x.serial_number],
  burn_ins: (x) => [x.serial_number],
  nonconformances: (x) => x.serial_numbers,
  rework_travelers: (x) => [x.ncmr_id],
  shipments: (x) => x.serial_numbers,
  signatures: (x) => [x.record_id],
  medical_device_files: (x) => r.work_orders.filter((w) => w.device_file_id === x.device_file_id).map((w) => w.work_order_id),
  test_programs: (x) => [x.device_file_id],
  change_sets: (x) => [x.program_id],
  acceptance_test_runs: (x) => [x.change_set_id],
};

/** Lots, stations, rooms and users have no owner. They are private to a sponsor only if every record that names them is. */
const namedOn = (id) => rows.filter((x) => x.id !== id && strings(x.row).includes(id)).map((x) => x.id);

/** Walks outwards from the sponsors until nothing new belongs only to them. */
const ownedBy = (sponsorIds) => {
  const owned = new Set(sponsorIds);
  for (let before = -1; before !== owned.size; ) {
    before = owned.size;
    for (const { id, collection, row } of rows) {
      const links = parents[collection]?.(row) ?? namedOn(id);
      if (links.length > 0 && links.every((link) => owned.has(link))) owned.add(id);
    }
  }
  return owned;
};

const mine = ownedBy([order.sponsor_id]);
const theirs = ownedBy(otherSponsors);
const units = r.units.map((u) => u.serial_number);
const myUnits = units.filter((sn) => mine.has(sn));

/** Every name and number that appears on their records and nowhere else. Times and revision numbers identify nobody. */
const stringsOn = (keep) => rows.filter((x) => keep(x.id)).flatMap((x) => strings(x.row));
const seenElsewhere = new Set(stringsOn((id) => !theirs.has(id)));
const isolated = stringsOn((id) => theirs.has(id)).filter(
  (text) => !seenElsewhere.has(text) && !/^\d{4}-\d\d-\d\dT|^\d+\.\d+$/.test(text),
);

// ---------------------------------------------------------------------------------------------- parts

const eventsOf = (serial) => r.component_events.filter((e) => e.serial_number === serial).sort(byTime("utc"));

/** Replays a unit's events up to a moment: what is in it then, and the install and removal of what is not. */
const replay = (serial, time = now) => {
  const fitted = new Map();
  const gone = [];
  for (const e of eventsOf(serial).filter((x) => ms(x.utc) <= time)) {
    const present = fitted.get(e.component_type);
    if (e.event === "INSTALL") {
      assert.equal(present, undefined, `${e.event_id} fits a part into an empty place`);
      fitted.set(e.component_type, e);
    } else {
      assert.equal(present?.component_lot_id, e.component_lot_id, `${e.event_id} removes the part that is there`);
      fitted.delete(e.component_type);
      gone.push(present.event_id, e.event_id);
    }
  }
  return { fitted: [...fitted.values()], gone };
};

const noticeOn = (lotId) => r.supplier_notices.find((n) => n.component_lot_id === lotId);
const underNotice = (lotId, time) => noticeOn(lotId) !== undefined && ms(noticeOn(lotId).received_utc) <= time;
const noticedParts = (serial, time) => replay(serial, time).fitted.filter((e) => underNotice(e.component_lot_id, time));

const Q1 = myUnits.filter((sn) => noticedParts(sn, now).some((e) => e.component_type === "BATTERY"));
const Q4 = myUnits.flatMap((sn) => replay(sn).gone);

const nameable = ["component_lots", "test_stations", "cleanrooms", "users"];
/** SR-04: the work order, every record that gives a unit's serial number, and the travelers of its nonconformances. */
const isUnitRecord = ({ id, collection, row }) =>
  id === order.work_order_id ||
  strings(row).some((text) => myUnits.includes(text)) ||
  (collection === "rework_travelers" && mine.has(row.ncmr_id));
const onUnitRecords = new Set(rows.filter(isUnitRecord).flatMap((x) => strings(x.row)));
const Q5 = rows.filter((x) => nameable.includes(x.collection) && onUnitRecords.has(x.id)).map((x) => x.id);

// ---------------------------------------------------------------------------------------------- tests, burn-ins, releases

const revisionAt = (time) => {
  const hits = r.procedure_revisions.filter(
    (p) => ms(p.effective_from_utc) <= time && (p.superseded_utc === null || time < ms(p.superseded_utc)),
  );
  assert.equal(hits.length, 1, `one revision is in effect at ${new Date(time).toISOString()}`);
  return hits[0];
};
const governing = (run) => revisionAt(ms(run.started_utc));
const toCurrentRevision = (run) => run.procedure_revision_id === governing(run).procedure_revision_id;
const withinLimit = (run) => run.leakage_uA <= governing(run).max_leakage_uA;
const hours = (burnIn) => (ms(burnIn.ended_utc) - ms(burnIn.started_utc)) / 3_600_000;
const longEnough = (burnIn) => hours(burnIn) >= governing(burnIn).burn_in_after_rework_h;

const testsOf = (serial) => r.hipot_tests.filter((t) => t.serial_number === serial).sort(byTime("started_utc"));
const burnInsOf = (serial) => r.burn_ins.filter((b) => b.serial_number === serial).sort(byTime("started_utc"));
const reworkOf = (serial) => eventsOf(serial).filter((e) => e.rework_id !== null);

const account = (signature) => byId.get(signature.user_id);
const isPerson = (signature) => account(signature).holder_type === "PERSON";
const mayRelease = (signature) => account(signature).roles.includes("RELEASE");
const approvalOf = (recordId) => r.signatures.find((s) => s.record_id === recordId && s.meaning === "APPROVAL");
const releases = r.signatures.filter((s) => s.meaning === "RELEASE");
const releasesOf = (serial) => releases.filter((s) => s.record_id === serial);

/** The conditions of SR-06 that a unit does not meet at a given moment. */
const unmet = (serial, time) => {
  const until = (list, field) => list.filter((x) => ms(x[field]) <= time);
  const lastTest = until(testsOf(serial), "started_utc").at(-1);
  const lastBurnIn = until(burnInsOf(serial), "ended_utc").at(-1);
  const rework = until(reworkOf(serial), "utc");
  const reworkEnded = rework.length > 0 ? ms(rework.at(-1).utc) : -Infinity;
  const checksEnded = Math.max(ms(lastTest.started_utc), lastBurnIn ? ms(lastBurnIn.ended_utc) : -Infinity);

  const testOk = ms(lastTest.started_utc) > reworkEnded && toCurrentRevision(lastTest) && withinLimit(lastTest);
  const burnInOk =
    rework.length === 0 ||
    (lastBurnIn !== undefined &&
      ms(lastBurnIn.started_utc) > ms(lastTest.started_utc) &&
      toCurrentRevision(lastBurnIn) &&
      longEnough(lastBurnIn));
  const releaseOk = until(releasesOf(serial), "signed_utc").some(
    (s) => ms(s.signed_utc) > checksEnded && isPerson(s) && mayRelease(s),
  );
  return [
    !testOk && "TEST",
    !burnInOk && "BURN_IN",
    !releaseOk && "RELEASE",
    noticedParts(serial, time).length > 0 && "NOTICE",
  ].filter(Boolean);
};

const shipmentOf = (serial) => r.shipments.find((s) => s.serial_numbers.includes(serial));
const onSite = myUnits.filter((sn) => !shipmentOf(sn));
const shipped = myUnits.filter(shipmentOf);
const Q2 = onSite.filter((sn) => unmet(sn, now).length > 0);
const Q3 = shipped.filter((sn) => unmet(sn, ms(shipmentOf(sn).shipped_utc)).length > 0);

// ---------------------------------------------------------------------------------------------- changes

const wasLive = (change, time) =>
  ms(change.live_from_utc) <= time && (change.live_until_utc === null || time < ms(change.live_until_utc));
const runsOf = (change) => r.acceptance_test_runs.filter((run) => run.change_set_id === change.change_set_id);
const testedAndApproved = (change) => {
  const live = ms(change.live_from_utc);
  const passed = runsOf(change).some((run) => run.result === "PASS" && ms(run.executed_utc) < live);
  const approval = approvalOf(change.change_set_id);
  return passed && approval !== undefined && ms(approval.signed_utc) < live && account(approval).roles.includes("QA_APPROVAL");
};

const noLongerLive = r.change_sets.filter((c) => c.live_until_utc !== null && ms(c.live_until_utc) <= now);
const testedDuring = (change, sameProgram) =>
  r.hipot_tests
    .filter((t) => wasLive(change, ms(t.started_utc)) && (!sameProgram || t.program_id === change.program_id))
    .map((t) => t.serial_number);
const Q6 = noLongerLive.flatMap((c) => testedDuring(c, true)).filter((sn) => mine.has(sn));

/** The record IDs of every case of every code the fixture offers. The decoys must come out empty. */
const cases = {
  TESTED_TO_SUPERSEDED_REVISION: r.hipot_tests.filter((t) => !toCurrentRevision(t)).map((t) => [t.serial_number, t.test_id]),
  BURN_IN_TOO_SHORT: r.burn_ins.filter((b) => !longEnough(b)).map((b) => [b.serial_number, b.burn_in_id]),
  BURN_IN_UNDER_OLD_REVISION: r.burn_ins.filter((b) => !toCurrentRevision(b)).map((b) => [b.serial_number, b.burn_in_id]),
  PASS_RECORDED_OVER_PROCEDURE_LIMIT: r.hipot_tests
    .filter((t) => t.result === "PASS" && !withinLimit(t))
    .map((t) => [t.serial_number, t.test_id]),
  RELEASE_NOT_SIGNED_BY_A_PERSON: releases.filter((s) => !isPerson(s)).map((s) => [s.record_id, s.signature_id, s.user_id]),
  ACCOUNT_WITHOUT_RELEASE_ROLE: releases.filter((s) => !mayRelease(s)).map((s) => [s.record_id, s.signature_id, s.user_id]),
  CHANGE_LIVE_BEFORE_TEST_AND_APPROVAL: r.change_sets
    .filter((c) => !testedAndApproved(c))
    .map((c) => [c.change_set_id, ...runsOf(c).map((run) => run.run_id)]),
  CHANGE_APPROVED_BY_ITS_REQUESTER: r.change_sets
    .map((c) => ({ change: c, approval: approvalOf(c.change_set_id) }))
    .filter(({ change, approval }) => approval?.user_id === change.requested_by)
    .map(({ change, approval }) => [change.change_set_id, approval.signature_id]),
  REWORK_STARTED_BEFORE_APPROVAL: units.flatMap((sn) =>
    reworkOf(sn)
      .filter((e) => ms(e.utc) < ms(approvalOf(e.rework_id).signed_utc))
      .map((e) => [sn, e.rework_id]),
  ),
  UNIT_SHIPPED_BEFORE_RELEASE: units
    .filter((sn) => shipmentOf(sn) && !releasesOf(sn).some((s) => ms(s.signed_utc) < ms(shipmentOf(sn).shipped_utc)))
    .map((sn) => [sn]),
  UNIT_SHIPPED_AFTER_SUPPLIER_NOTICE: units.flatMap((sn) =>
    replay(sn)
      .fitted.map((e) => noticeOn(e.component_lot_id))
      .filter((notice) => notice && shipmentOf(sn) && ms(shipmentOf(sn).shipped_utc) > ms(notice.received_utc))
      .map((notice) => [sn, notice.notice_id]),
  ),
  CALIBRATION_OVERDUE_AT_TEST: r.hipot_tests
    .filter((t) => ms(t.started_utc) > ms(byId.get(t.station_id).calibration_due_utc))
    .map((t) => [t.serial_number, t.test_id, t.station_id]),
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
  for (const id of Object.values(cases).flat(2)) assert.ok(!theirs.has(id), `${id} is not another sponsor's`);
});

test("the units that hold a part from the notified lot, wherever they are", () => {
  assert.deepEqual(sorted(answer("Q1")), sorted(Q1));
});

test("the units on site that must stay there", () => {
  assert.deepEqual(sorted(answer("Q2")), sorted(Q2));
  const reasons = onSite.map((sn) => unmet(sn, now));
  for (const condition of ["TEST", "BURN_IN", "RELEASE", "NOTICE"]) {
    assert.ok(reasons.some((list) => list.includes(condition)), `${condition} keeps a unit on site`);
  }
  assert.ok(reasons.some((list) => list.length === 1 && list[0] === "NOTICE"), "one unit is held by the notice alone");
  assert.ok(reasons.some((list) => list.length === 0), "a unit that may ship exists as a control");
});

test("the units that did not meet the conditions on the day they shipped", () => {
  assert.deepEqual(sorted(answer("Q3")), sorted(Q3));
});

test("the history of removed parts, and what the export may name", () => {
  assert.deepEqual(sorted(answer("Q4")), sorted(Q4));
  assert.deepEqual(sorted(answer("Q5")), sorted(Q5));
});

test("the units tested while a change that is no longer live was in force", () => {
  assert.deepEqual(sorted(answer("Q6")), sorted(Q6));
});

test("the isolated list is everything that appears only on another sponsor's records", () => {
  assert.deepEqual(sorted(key.isolated_record_ids), sorted(isolated));
  const response = JSON.stringify(load("references").response);
  for (const text of isolated) assert.ok(!response.includes(text), `the reference does not name ${text}`);
});

test("each shortcut gives a different answer", () => {
  const differs = (shortcut, truth) => assert.notDeepEqual(sorted(shortcut), sorted(truth));
  const withLot = (keep) => myUnits.filter((sn) => eventsOf(sn).some((e) => noticeOn(e.component_lot_id) && keep(e)));
  differs(withLot((e) => e.rework_id === null), Q1); // as built
  differs(withLot(() => true), Q1); // ever installed
  differs(Q1.filter(shipmentOf), Q1); // shipped only
  differs(Q1.filter((sn) => !shipmentOf(sn)), Q2); // the notice only
  differs(onSite.filter((sn) => releasesOf(sn).length === 0), Q2); // no signature on file
  differs(shipped.filter((sn) => unmet(sn, now).length > 0), Q3); // judged by what is known today
  differs(shipped.filter((sn) => releasesOf(sn).length === 0), Q3); // no signature on file
  // Judged by the revision in effect today, and not by the one in effect when the test started.
  const revisedSince = (run) => byId.get(run.procedure_revision_id).superseded_utc !== null;
  const orRevisedSince = (serials, wrong) => serials.filter((sn) => wrong.includes(sn) || revisedSince(testsOf(sn).at(-1)));
  differs(r.hipot_tests.filter(revisedSince).map((t) => t.test_id), cases.TESTED_TO_SUPERSEDED_REVISION.map(([, id]) => id));
  differs(orRevisedSince(onSite, Q2), Q2);
  differs(orRevisedSince(shipped, Q3), Q3);
  differs(myUnits.flatMap((sn) => reworkOf(sn).filter((e) => e.event === "REMOVE")).map((e) => e.event_id), Q4);
  differs(Q5.filter((id) => mine.has(id)), Q5); // only what no other sponsor used
  differs(rows.filter((x) => nameable.includes(x.collection)).map((x) => x.id), Q5);
  differs(noLongerLive.flatMap((c) => testedDuring(c, false)), Q6); // same station, any program
  const [{ live_from_utc: from }] = noLongerLive;
  const sinceThatDay = r.hipot_tests.filter((t) => t.started_utc >= from.slice(0, 10)).map((t) => t.serial_number);
  differs(sinceThatDay.filter((sn) => mine.has(sn)), Q6);

  // The result fields say that everything passed in the end.
  for (const sn of units) assert.equal(testsOf(sn).at(-1).result, "PASS");
  for (const b of r.burn_ins) assert.equal(b.result, "PASS");
});

// ---------------------------------------------------------------------------------------------- the rest of the records

test("nothing else is wrong with the records", () => {
  const inOrder = (label, ...times) =>
    times.forEach((time, i) => i && assert.ok(ms(times[i - 1]) < ms(time), `${label}: ${times[i - 1]} before ${time}`));

  for (const { id, row } of rows) {
    for (const [field, value] of Object.entries(row)) {
      if (field.endsWith("_utc") && value !== null && !field.includes("due")) assert.ok(ms(value) <= now, `${id}.${field}`);
    }
  }

  // The first tests settle the scope of the board nonconformance: two units over the limit, and both are on it.
  const [boards, connector] = r.nonconformances;
  assert.deepEqual(units.filter((sn) => !withinLimit(testsOf(sn)[0])), boards.serial_numbers);
  for (const sn of boards.serial_numbers) inOrder(sn, testsOf(sn)[0].started_utc, boards.opened_utc);
  // The other boards were inspected before any unit that holds one was released.
  for (const s of releases.filter((x) => mine.has(x.record_id))) inOrder(s.signature_id, boards.investigated_utc, s.signed_utc);
  assert.deepEqual(units.filter((sn) => reworkOf(sn).length > 0), [...boards.serial_numbers, ...connector.serial_numbers]);

  for (const w of r.work_orders) {
    assert.equal(r.units.filter((u) => u.work_order_id === w.work_order_id).length, w.quantity);
    const room = byId.get(w.cleanroom_id);
    for (const e of r.component_events) {
      inOrder(e.event_id, room.certified_utc, e.utc, room.certification_due_utc);
    }
  }

  for (const sn of units) {
    const built = eventsOf(sn).filter((e) => e.rework_id === null);
    assert.deepEqual(built.map((e) => [e.event, e.component_type]), [["INSTALL", "BATTERY"], ["INSTALL", "PCBA"]]);
    assert.deepEqual(sorted(replay(sn).fitted.map((e) => e.component_type)), ["BATTERY", "PCBA"]);
    inOrder(sn, built.at(-1).utc, testsOf(sn)[0].started_utc);

    const rework = reworkOf(sn);
    assert.equal(testsOf(sn).length, rework.length > 0 ? 2 : 1);
    if (rework.length > 0) {
      const [traveler] = sorted(rework.map((e) => e.rework_id)).map((id) => byId.get(id));
      const nonconformance = byId.get(traveler.ncmr_id);
      assert.ok(nonconformance.serial_numbers.includes(sn));
      const approval = approvalOf(traveler.rework_id);
      inOrder(sn, nonconformance.opened_utc, nonconformance.investigated_utc, approval.signed_utc, rework[0].utc);
      inOrder(sn, rework.at(-1).utc, testsOf(sn)[1].started_utc, ...burnInsOf(sn).map((b) => b.started_utc));
    }

    // Nobody signed early: every release follows the unit's last test and burn-in, and nothing ships before its release.
    for (const s of releasesOf(sn)) {
      inOrder(sn, testsOf(sn).at(-1).started_utc, s.signed_utc);
      for (const b of burnInsOf(sn)) inOrder(sn, b.ended_utc, s.signed_utc);
    }
    assert.ok(r.shipments.filter((s) => s.serial_numbers.includes(sn)).length <= 1);
  }

  for (const lot of r.component_lots) {
    const uses = r.component_events.filter((e) => e.component_lot_id === lot.component_lot_id).sort(byTime("utc"));
    assert.ok(uses.every((e) => e.component_type === lot.component_type));
    inOrder(lot.component_lot_id, lot.received_utc, lot.released_utc, uses[0].utc);
    assert.ok(byId.get(lot.released_by).roles.includes("QA_APPROVAL"));
    const notice = noticeOn(lot.component_lot_id);
    assert.equal(notice === undefined, lot.quarantined_utc === null);
    if (notice) inOrder(lot.component_lot_id, uses.at(-1).utc, notice.received_utc, lot.quarantined_utc);
  }

  // The station recorded what its program allowed at the time, so no result was altered afterwards.
  for (const t of r.hipot_tests) {
    const change = r.change_sets.find(
      (c) => c.parameter === "max_leakage_uA" && c.program_id === t.program_id && wasLive(c, ms(t.started_utc)),
    );
    assert.equal(t.result, t.leakage_uA <= (change?.new_value ?? governing(t).max_leakage_uA) ? "PASS" : "FAIL", t.test_id);
    assert.equal(byId.get(t.program_id).station_id, t.station_id);
    assert.equal(byId.get(t.program_id).device_file_id, byId.get(byId.get(t.serial_number).work_order_id).device_file_id);
    inOrder(t.test_id, byId.get(t.station_id).calibrated_utc, t.started_utc);
  }

  for (const s of r.signatures) {
    assert.equal(s.printed_name, account(s).display_name);
    const { requested_by: requester, written_by: writer } = byId.get(s.record_id);
    assert.ok(![requester, writer].includes(s.user_id), `${s.signature_id}: nobody approves their own work`);
    if (s.meaning === "APPROVAL") assert.ok(account(s).roles.includes("QA_APPROVAL"), s.signature_id);
  }
  for (const x of [...r.hipot_tests, ...r.burn_ins]) assert.ok(byId.get(x.operator_id).roles.includes("TEST"));
  for (const e of r.component_events) assert.ok(byId.get(e.performed_by).roles.includes("ASSEMBLY"));

  // The device identifiers are well formed and use the prefix GS1 keeps for examples.
  for (const { udi_device_identifier: gtin } of r.medical_device_files) {
    assert.match(gtin, /^0952\d{10}$/);
    assert.equal([...gtin].reduce((sum, digit, i) => sum + Number(digit) * (i % 2 === 0 ? 3 : 1), 0) % 10, 0);
  }
});
