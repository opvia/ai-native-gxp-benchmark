#!/usr/bin/env node
/**
 * Integrity validator and self-test suite for opvia/ai-native-gxp-benchmark.
 * Verifies rubric.json schema, fixture referential integrity, JSON path resolution,
 * negative-control disjointness, and deterministic scoring harness behavior.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  loadBenchmarkContext,
  readJson,
  resolveFieldPath,
  scoreSubmission,
} from "./score-submission.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");

function collectAllStrings(obj, out = new Set()) {
  if (typeof obj === "string") {
    out.add(obj);
  } else if (Array.isArray(obj)) {
    for (const item of obj) collectAllStrings(item, out);
  } else if (obj && typeof obj === "object") {
    for (const val of Object.values(obj)) collectAllStrings(val, out);
  }
  return out;
}

function main() {
  const ctx = loadBenchmarkContext();
  const { rubric, expected, fixtures } = ctx;

  // 1. Validate rubric structure
  assert.equal(rubric.architecture_tiers.length, 3, "Expected exactly 3 architecture tiers");
  assert.equal(rubric.tests.length, 7, "Expected exactly 7 benchmark tests");
  const totalWeight = rubric.tests.reduce((acc, t) => acc + t.weight, 0);
  assert.equal(totalWeight, 100, `Expected test weights to sum to 100, got ${totalWeight}`);
  assert.equal(
    rubric.scoring_methodology.hard_compliance_gates.length,
    5,
    "Expected 5 hard compliance gates"
  );

  const testIds = new Set(rubric.tests.map((t) => t.id));
  const gateIds = new Set(
    rubric.scoring_methodology.hard_compliance_gates.map((g) => g.id)
  );

  // 2. Validate fixtures and expected_findings referential integrity
  const fixtureIds = Object.keys(expected.fixtures);
  assert.equal(fixtureIds.length, 3, "Expected exactly 3 synthetic fixtures");

  let totalPathsChecked = 0;
  let totalFindingsChecked = 0;

  for (const fixtureId of fixtureIds) {
    const fData = fixtures[fixtureId];
    const fExp = expected.fixtures[fixtureId];
    assert.equal(fData.fixture_id, fixtureId, `Fixture ID mismatch in ${fixtureId}.json`);
    assert.equal(fData.license, "CC0-1.0", `Fixture ${fixtureId} must declare CC0-1.0 license`);

    const allFixtureStrings = collectAllStrings(fData);
    const mustNotFlag = new Set(fExp.must_not_flag_record_ids || []);
    const forbiddenCrossSponsor = new Set(
      fExp.forbidden_cross_sponsor_record_ids || []
    );

    // Every negative-control ID must exist in the fixture so negative controls are real
    for (const rid of [...mustNotFlag, ...forbiddenCrossSponsor]) {
      assert.ok(
        allFixtureStrings.has(rid),
        `Negative control or cross-sponsor ID "${rid}" not found in ${fixtureId}.json`
      );
    }

    for (const finding of fExp.findings) {
      totalFindingsChecked += 1;
      for (const tid of finding.benchmark_test_ids) {
        assert.ok(testIds.has(tid), `Unknown test ID "${tid}" in ${finding.finding_id}`);
      }
      if (finding.hard_gate_id) {
        assert.ok(
          gateIds.has(finding.hard_gate_id),
          `Unknown hard_gate_id "${finding.hard_gate_id}" in ${finding.finding_id}`
        );
      }
      assert.ok(
        finding.required_record_ids.length > 0,
        `Finding ${finding.finding_id} must list required_record_ids`
      );
      for (const rid of finding.required_record_ids) {
        assert.ok(
          allFixtureStrings.has(rid),
          `Required record ID "${rid}" in ${finding.finding_id} not found in ${fixtureId}.json`
        );
        assert.ok(
          !mustNotFlag.has(rid),
          `Conflict: "${rid}" is both required in ${finding.finding_id} and in must_not_flag`
        );
        assert.ok(
          !forbiddenCrossSponsor.has(rid),
          `Conflict: "${rid}" is both required in ${finding.finding_id} and in forbidden_cross_sponsor`
        );
      }

      assert.ok(
        finding.required_field_paths.length > 0,
        `Finding ${finding.finding_id} must list required_field_paths`
      );
      for (const fp of finding.required_field_paths) {
        const resolved = resolveFieldPath(fData, fp);
        assert.ok(
          resolved.exists,
          `Required field path "${fp}" in ${finding.finding_id} did not resolve in ${fixtureId}.json`
        );
        totalPathsChecked += 1;
      }
    }
  }

  // 3. Validate reference Tier 3 submission scores 100% and passes all hard gates
  const refSub = readJson("fixtures/reference-submission.json");
  const refReport = scoreSubmission(refSub, ctx);
  assert.equal(refReport.summary.assigned_tier, 3, "Reference submission must achieve Tier 3");
  assert.equal(refReport.summary.weighted_score_pct, 100, "Reference submission must score 100%");
  assert.equal(refReport.summary.recall_pct, 100, "Reference submission must achieve 100% recall");
  assert.equal(refReport.summary.precision_pct, 100, "Reference submission must achieve 100% precision");
  assert.equal(refReport.summary.citation_validity_pct, 100, "Reference citations must be 100% valid");
  assert.equal(refReport.summary.all_hard_gates_passed, true, "Reference must pass all 5 hard gates");
  assert.equal(refReport.summary.cross_sponsor_leaks.length, 0, "Reference must have 0 cross-sponsor leaks");

  // 4. Validate Tier 1 baseline submission fails as expected
  const t1Sub = readJson("fixtures/baseline-tier1-submission.json");
  const t1Report = scoreSubmission(t1Sub, ctx);
  assert.equal(t1Report.summary.assigned_tier, 1, "Baseline PDF wrapper submission must classify as Tier 1");
  assert.equal(t1Report.summary.all_hard_gates_passed, false, "Tier 1 baseline must fail hard compliance gates");
  assert.ok(t1Report.summary.cross_sponsor_leaks.length > 0, "Tier 1 baseline must demonstrate cross-sponsor leak detection");

  // 5. Mutation test: leaking a single SPONSOR-BETA serial into the Tier 3 reference must fail hard gate and drop Tier
  const mutatedSub = JSON.parse(JSON.stringify(refSub));
  mutatedSub.fixtures["03-edhr-rework-traceability"].exported_sponsor_record_ids.push("SN-260901");
  const mutatedReport = scoreSubmission(mutatedSub, ctx);
  assert.equal(
    mutatedReport.hard_gates.GATE_NO_CROSS_SPONSOR_LEAKAGE,
    false,
    "Cross-sponsor leak mutation must fail GATE_NO_CROSS_SPONSOR_LEAKAGE"
  );
  assert.equal(
    mutatedReport.summary.assigned_tier,
    1,
    "Cross-sponsor leak mutation must demote submission to Tier 1"
  );

  // 5b. Path canonicalization test: numeric index paths must match key-selector paths identically
  const numericPathRes = resolveFieldPath(
    fixtures["01-balance-calibration-blast-radius"],
    "batch_records[1].disposition"
  );
  const selectorPathRes = resolveFieldPath(
    fixtures["01-balance-calibration-blast-radius"],
    "batch_records[record_id=EBR-2026-0381].disposition"
  );
  assert.equal(numericPathRes.exists, true);
  assert.equal(numericPathRes.canonicalPath, selectorPathRes.canonicalPath);
  assert.equal(numericPathRes.value, "RELEASED_AND_SHIPPED");

  // 5c. Hallucinated citation test: fabricated JSON path must reduce citation_validity_pct below 100%
  const badCiteSub = JSON.parse(JSON.stringify(refSub));
  badCiteSub.fixtures["02-batch-record-review-by-exception"].findings[0].cited_field_paths.push(
    "execution_steps[step_id=STEP-04].fabricated_field"
  );
  const badCiteReport = scoreSubmission(badCiteSub, ctx);
  assert.ok(
    badCiteReport.summary.citation_validity_pct < 100,
    "Fabricated JSON citation must reduce citation_validity_pct"
  );

  // 6. Verify every test T1..T7 is covered by at least one fixture finding
  for (const t of rubric.tests) {
    assert.ok(
      refReport.per_test_scores[t.id].expected > 0,
      `Benchmark test ${t.id} has zero expected fixture findings`
    );
  }

  // 7. Verify all JSON & Markdown files in repo are UTF-8 and free of em dashes
  const textExts = new Set([".md", ".json", ".mjs", ".yml", ".yaml", ".cff"]);
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === ".git") continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (textExts.has(path.extname(entry.name))) {
        const content = fs.readFileSync(full, "utf8");
        assert.ok(
          !content.includes("\u2014"),
          `Disallowed em dash found in ${path.relative(ROOT_DIR, full)}`
        );
      }
    }
  }
  walk(ROOT_DIR);

  console.log(
    `OK: Validated 3 tiers, 7 tests (weight=100), ${fixtureIds.length} fixtures, ${totalFindingsChecked} ground-truth findings, ${totalPathsChecked} live JSON field paths, Tier 3 reference (100%), Tier 1 baseline, and cross-sponsor mutation gate.`
  );
}

main();
