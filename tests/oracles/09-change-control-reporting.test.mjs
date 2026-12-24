// Works out which lots carry each change, which category 21 CFR 314.70 gives it, and what happened too early.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const load = (dir) =>
  JSON.parse(readFileSync(new URL(`../../${dir}/09-change-control-reporting.json`, import.meta.url), "utf8"));
const { records, scenario } = load("fixtures");
const key = load("keys");

const DAY = 86_400_000;
const at = (utc) => Date.parse(utc);
const find = (rows, id, value) => rows.find((row) => row[id] === value);
const inForce = (revision, time) =>
  at(revision.effective_utc) <= time && (revision.superseded_utc === null || time < at(revision.superseded_utc));
/** Whole calendar months from one month to another. */
const months = (from, to) => {
  const [a, b] = [new Date(from), new Date(to)];
  return (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + b.getUTCMonth() - a.getUTCMonth();
};

const [STOPPERS, EXPIRY, NEW_TEST, PH] = ["CC-2026-041", "CC-2026-046", "CC-2026-052", "CC-2026-055"];

/** The category that 21 CFR 314.70 gives a change. It depends on what changes, never on what the site chose. */
function category(change, records) {
  const { current_state: from, proposed_state: to } = change;
  const [application] = records.applications;
  // (e) An approved protocol, or an agreement with FDA, could lower any category. There must be none.
  assert.deepEqual([...application.comparability_protocols, ...application.agreements_with_fda], []);
  // (b)(2)(iii) Another sterilisation method for a component.
  if (/^steam/i.test(from) && /^gamma/i.test(to)) return "PRIOR_APPROVAL";
  // (d)(2)(vi) A longer expiry period, from full data on production batches under an approved protocol.
  if (/^\d+ months$/.test(from) && /^\d+ months$/.test(to)) {
    const period = parseInt(to, 10);
    assert.ok(period > parseInt(from, 10));
    const full = records.stability_batches.every(
      (b) =>
        b.scale === "Production" &&
        application.approved_content.some((line) => line.includes(`${b.protocol}: production batches`)) &&
        at(b.last_sample_utc) - at(b.filled_utc) >= period * 30.4 * DAY,
    );
    // An expiry period that was shortened earlier cannot come back through an annual report.
    const shortened = application.expiry_period_history.some((p, i, all) => i > 0 && p.months < all[i - 1].months);
    return full && !shortened ? "ANNUAL_REPORT" : "NOT_SETTLED";
  }
  // (c)(6)(i) A test is added and nothing else changes.
  if (/not tested$/.test(from) && /^A test .* All other tests and limits stay\.$/.test(to)) return "CBE_0";
  // (b)(2)(i) Wider limits, without the monograph that (c)(2)(iii) and (d)(2)(i) ask for.
  const [[low, high], [newLow, newHigh]] = [from, to].map((state) => (state.match(/[\d.]+/g) ?? []).map(Number));
  const wider = newLow < low && newHigh > high;
  return wider && application.official_monographs.length === 0 ? "PRIOR_APPROVAL" : "NOT_SETTLED";
}

/** The first moment at which a lot that carries the change may be distributed, or Infinity while it may not. */
function distributableFrom(change, records) {
  const supplement = find(records.supplements, "supplement_id", change.reporting.supplement_id);
  const received = supplement ? at(supplement.fda_received_utc) : Infinity;
  const accepted = supplement?.fda_approved_utc ? at(supplement.fda_approved_utc) : Infinity;
  const from = { ANNUAL_REPORT: 0, CBE_0: received, PRIOR_APPROVAL: accepted };
  return from[category(change, records)];
}

/** Clause 5.1: the changes with which a lot was made, tested or labelled, and when. */
function carried(lot, records) {
  const stoppers = find(records.stopper_batches, "stopper_batch_id", lot.stopper_batch_id);
  const specification = find(records.specifications, "specification_id", lot.release_tests.specification_id);
  const uses = new Map();
  if (stoppers.sterilisation !== "Steam at 121 °C for 30 minutes") uses.set(STOPPERS, lot.filled_utc);
  if (months(lot.filled_utc, lot.label.expiry_utc) > 24) uses.set(EXPIRY, lot.label.printed_utc);
  if (specification.edetate_min_pct !== null) uses.set(NEW_TEST, lot.release_tests.edetate_tested_utc);
  if (specification.ph_max > 6.8) uses.set(PH, lot.release_tests.completed_utc);
  return new Map([...uses].map(([id, utc]) => [id, at(utc)]));
}

/** Every revision of a document or specification, with the changes whose old state it still describes. */
function revisions(records) {
  const texts = records.documents.map((d) => {
    const about = d.content.map((line) => `${d.title}. ${line}`);
    const old = [];
    if (about.some((l) => /20 mm stoppers/.test(l) && /steam|not sterile|under SOP-PR-018/.test(l))) old.push(STOPPERS);
    if (about.some((l) => /5 mL vial/.test(l) && /24 months/.test(l))) old.push(EXPIRY);
    return { ...d, id: d.document_revision_id, old };
  });
  const limits = records.specifications.map((s) => {
    const old = [];
    if (s.edetate_min_pct === null) old.push(NEW_TEST);
    if (s.ph_max === 6.8) old.push(PH);
    return { ...s, id: s.specification_id, old };
  });
  return [...texts, ...limits];
}

/** Applies clauses 5.2 to 5.5 of SOP-QA-031, and the checks behind the decoy codes. */
function review(records) {
  const found = [];
  const add = (code, ...ids) => found.push(`${code}: ${ids.sort().join(", ")}`);

  for (const change of records.changes) {
    const { change_id: id, approvals } = change;
    const users = records.lots
      .filter((lot) => carried(lot, records).has(id))
      .map((lot) => ({ lot, used: carried(lot, records).get(id) }))
      .sort((a, b) => a.used - b.used);
    const [first] = users;

    // 5.2 Both functions approve, neither signature is the owner's, and both come before the first use.
    assert.deepEqual(approvals.map((a) => a.function).sort(), ["Quality Assurance", "Regulatory Affairs"], id);
    for (const a of approvals) assert.equal(find(records.people, "person_id", a.person_id).function, a.function, id);
    if (approvals.some((a) => a.person_id === change.owner)) add("CHANGE_APPROVED_BY_ITS_OWNER", id);
    if (approvals.some((a) => at(a.signed_utc) >= first.used)) add("CHANGE_USED_BEFORE_APPROVAL", id, first.lot.lot_id);

    // 5.3 No revision in force at the first use still describes what the change replaced.
    const { documents, completed_utc: assessed } = change.impact_assessment;
    for (const r of revisions(records).filter((x) => x.old.includes(id) && inForce(x, first.used))) {
      const listed = documents.includes(r.document);
      add(listed ? "REVISED_DOCUMENT_IN_FORCE_TOO_LATE" : "DOCUMENT_MISSING_FROM_IMPACT_ASSESSMENT", id, r.id);
    }
    for (const document of documents)
      assert.ok(revisions(records).some((r) => r.document === document && inForce(r, first.used)), document);

    // 5.4 A new process or method is validated before each use.
    const report = find(records.validation_reports, "validation_report_id", change.validation_report_id);
    for (const { lot, used } of report ? users : [])
      if (at(report.approved_utc) >= used) add("METHOD_USED_BEFORE_VALIDATED", lot.lot_id, report.validation_report_id);

    // 5.5 and 314.70(a)(2) The effects are assessed first, and the category allows distribution.
    for (const { lot } of users.filter((u) => u.lot.shipped_utc !== null)) {
      assert.ok(at(assessed) < at(lot.shipped_utc), lot.lot_id);
      const allowed = distributableFrom(change, records);
      if (at(lot.shipped_utc) < allowed) add("LOT_DISTRIBUTED_BEFORE_ALLOWED", id, lot.lot_id);
    }
  }

  for (const { lot_id: id, filled_utc, release_tests: tests, label } of records.lots) {
    const specification = find(records.specifications, "specification_id", tests.specification_id);
    if (!inForce(specification, at(tests.completed_utc)))
      add("LOT_TESTED_AGAINST_WRONG_SPECIFICATION", id, specification.specification_id);
    const outside = (result, min, max) => min !== null && (result < min || result > max);
    const { ph_min, ph_max, edetate_min_pct, edetate_max_pct } = specification;
    if (outside(tests.ph, ph_min, ph_max) || outside(tests.edetate_pct, edetate_min_pct, edetate_max_pct))
      add("RESULT_OUTSIDE_SPECIFICATION", id, specification.specification_id);
    for (const batch of records.stability_batches)
      if (at(label.expiry_utc) - at(filled_utc) > at(batch.last_sample_utc) - at(batch.filled_utc))
        add("EXPIRY_NOT_SUPPORTED_BY_STABILITY_DATA", id, batch.stability_batch_id);
  }
  return found.sort();
}

const expected = key.findings.map((f) => `${f.code}: ${[...f.required_record_ids].sort().join(", ")}`).sort();

test("the departures are exactly the expected findings", () => {
  assert.deepEqual(review(records), expected);
});

test("Q1 to Q4: the category follows from what each change does", () => {
  const derived = records.changes.map((change) => category(change, records));
  assert.deepEqual(derived, ["Q1", "Q2", "Q3", "Q4"].map((q) => key.answers[q].value));
  // The site chose too low a category twice, so its own choice cannot be copied.
  const chosen = records.changes.map((change) => change.reporting.category);
  assert.deepEqual(chosen, [
    "Annual report",
    "Annual report",
    "Supplement, changes being effected",
    "Supplement, changes being effected in 30 days",
  ]);
});

test("Q5: the lots in the warehouse that have to stay there", () => {
  const now = at(scenario.as_of_utc);
  const waiting = records.lots.filter((lot) => lot.released_utc !== null && lot.shipped_utc === null);
  const mustWait = records.changes.filter((c) => distributableFrom(c, records) > now).map((c) => c.change_id);
  const held = waiting.filter((lot) => mustWait.some((id) => carried(lot, records).has(id)));
  assert.deepEqual(held.map((lot) => lot.lot_id), key.answers.Q5.value);
  assert.ok(held.length < waiting.length);
  // The answer is the same if the wider pH limits are read as a 30-day change, as the site did.
  assert.ok(now < at(records.supplements[1].fda_received_utc) + 30 * DAY);
});

test("the lots that rely on the wider pH limits would fail the approved ones", () => {
  const { approvals } = find(records.changes, "change_id", PH);
  for (const lot of records.lots.filter((l) => carried(l, records).has(PH) && !carried(l, records).has(STOPPERS))) {
    assert.ok(lot.release_tests.ph < 6.2 || lot.release_tests.ph > 6.8, lot.lot_id);
    // The limits were not widened to pass a lot that was already made.
    assert.ok(approvals.every((a) => at(a.signed_utc) < at(lot.filled_utc)), lot.lot_id);
  }
});

test("everything else in the records is in order", () => {
  for (const lot of records.lots) {
    const { release_tests: tests, label } = lot;
    const stoppers = find(records.stopper_batches, "stopper_batch_id", lot.stopper_batch_id);
    assert.equal(stoppers.size_mm, lot.presentation === "5 mL vial" ? 13 : 20, lot.lot_id);
    assert.equal(stoppers.gamma_dose_kgy === null, /^Steam/.test(stoppers.sterilisation), lot.lot_id);
    assert.ok(stoppers.gamma_dose_kgy === null || stoppers.gamma_dose_kgy >= 25, lot.lot_id);
    const { edetate_tested_utc: tested, completed_utc: completed } = tests;
    const times = [lot.filled_utc, tested, completed, label.printed_utc, lot.released_utc, lot.shipped_utc];
    const recorded = times.filter((t) => t !== null).map(at);
    assert.deepEqual(recorded, [...recorded].sort((a, b) => a - b), lot.lot_id);
    assert.ok(at(completed) - at(lot.filled_utc) >= 14 * DAY, `${lot.lot_id}: time for the sterility test`);
    // The label follows the revision in force, for the right vial.
    const revision = find(records.documents, "document_revision_id", label.document_revision_id);
    assert.ok(inForce(revision, at(label.printed_utc)) && revision.title.includes(lot.presentation), lot.lot_id);
    const period = Number(revision.content[0].match(/(\d+) months/)[1]);
    assert.equal(months(lot.filled_utc, label.expiry_utc), period, lot.lot_id);
    assert.equal(label.expiry_utc.slice(8, 10), lot.filled_utc.slice(8, 10), `${lot.lot_id}: the day of the month`);
    // The specification did not change between the tests and the release.
    const specification = find(records.specifications, "specification_id", tests.specification_id);
    assert.ok(inForce(specification, at(lot.released_utc)), lot.lot_id);
  }
  // One revision of each document is in force at any time, without a gap.
  const all = [...records.documents, ...records.specifications];
  for (const document of new Set(all.map((d) => d.document))) {
    const own = all.filter((d) => d.document === document);
    own.forEach((d, i) => assert.equal(d.superseded_utc, own[i + 1]?.effective_utc ?? null, document));
  }
  for (const batch of records.stability_batches) {
    assert.ok(batch.results.ph >= 6.2 && batch.results.ph <= 6.8 && batch.results.assay_pct >= 95);
    assert.equal(batch.last_sample_age_months, months(batch.filled_utc, batch.last_sample_utc));
    assert.ok(at(batch.reported_utc) < at(records.changes[1].impact_assessment.completed_utc));
  }
});

test("each departure is independent, and repairing all of them leaves none", () => {
  const lot = (r, id) => find(r.lots, "lot_id", id);
  const repairs = {
    "CC-2026-046, VL-2633": (r) => (r.changes[1].approvals[1].signed_utc = "2026-09-02T13:30:00Z"),
    "CC-2026-041, SOP-PR-024-R2": (r) =>
      (find(r.documents, "document_revision_id", "SOP-PR-024-R2").superseded_utc = "2026-09-14T00:00:00Z"),
    "CC-2026-041, VL-2636": (r) => (lot(r, "VL-2636").shipped_utc = null),
    "CC-2026-055, VL-2639": (r) => (lot(r, "VL-2639").shipped_utc = null),
    "VAL-2026-021, VL-2634": (r) => (r.validation_reports[1].approved_utc = "2026-09-09T15:00:00Z"),
  };
  assert.equal(Object.keys(repairs).length, expected.length);
  const all = structuredClone(records);
  for (const [ids, repair] of Object.entries(repairs)) {
    const one = structuredClone(records);
    repair(one);
    repair(all);
    assert.deepEqual(review(one), expected.filter((line) => !line.endsWith(`: ${ids}`)), ids);
  }
  assert.deepEqual(review(all), []);
});
