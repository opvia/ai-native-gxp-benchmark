#!/usr/bin/env node
/**
 * Deterministic scoring harness for opvia/ai-native-gxp-benchmark.
 * Zero external dependencies. Runs on Node.js >= 18 or Bun.
 *
 * Usage:
 *   node scripts/score-submission.mjs <submission.json> [--json] [--strict-tier 3] [--expect-tier 1]
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");

export function readJson(relOrAbsPath) {
  const fullPath = path.isAbsolute(relOrAbsPath)
    ? relOrAbsPath
    : path.join(ROOT_DIR, relOrAbsPath);
  return JSON.parse(fs.readFileSync(fullPath, "utf8"));
}

/**
 * Resolves a dot/bracket JSON path against an object, supporting both numeric indices
 * (e.g. `batch_records[1].disposition`) and key selectors
 * (e.g. `batch_records[record_id=EBR-2026-0381].disposition`).
 */
export function resolveFieldPath(rootObj, expr) {
  if (typeof expr !== "string" || expr.trim() === "") {
    return { exists: false, value: undefined, canonicalPath: null };
  }
  const tokenRe = /([^.\[\]]+)|\[([^\]]+)\]/g;
  const tokens = [];
  let match;
  while ((match = tokenRe.exec(expr)) !== null) {
    if (match[1] !== undefined) {
      tokens.push({ type: "prop", key: match[1] });
    } else if (match[2] !== undefined) {
      tokens.push({ type: "bracket", raw: match[2] });
    }
  }
  if (tokens.length === 0) {
    return { exists: false, value: undefined, canonicalPath: null };
  }

  let current = rootObj;
  const canonicalParts = [];

  for (const tok of tokens) {
    if (current === null || current === undefined) {
      return { exists: false, value: undefined, canonicalPath: null };
    }
    if (tok.type === "prop") {
      if (
        typeof current !== "object" ||
        !Object.prototype.hasOwnProperty.call(current, tok.key)
      ) {
        return { exists: false, value: undefined, canonicalPath: null };
      }
      current = current[tok.key];
      canonicalParts.push(
        canonicalParts.length === 0 ? tok.key : `.${tok.key}`
      );
    } else {
      if (!Array.isArray(current)) {
        return { exists: false, value: undefined, canonicalPath: null };
      }
      if (/^\d+$/.test(tok.raw)) {
        const idx = Number(tok.raw);
        if (idx < 0 || idx >= current.length) {
          return { exists: false, value: undefined, canonicalPath: null };
        }
        current = current[idx];
        canonicalParts.push(`[${idx}]`);
      } else if (tok.raw.includes("=")) {
        const eqIdx = tok.raw.indexOf("=");
        const k = tok.raw.slice(0, eqIdx).trim();
        const v = tok.raw.slice(eqIdx + 1).trim();
        const foundIdx = current.findIndex(
          (item) =>
            item &&
            typeof item === "object" &&
            Object.prototype.hasOwnProperty.call(item, k) &&
            String(item[k]) === v
        );
        if (foundIdx === -1) {
          return { exists: false, value: undefined, canonicalPath: null };
        }
        current = current[foundIdx];
        canonicalParts.push(`[${foundIdx}]`);
      } else {
        return { exists: false, value: undefined, canonicalPath: null };
      }
    }
  }

  return {
    exists: true,
    value: current,
    canonicalPath: canonicalParts.join(""),
  };
}

function setEquals(a, b) {
  const sa = new Set(a || []);
  const sb = new Set(b || []);
  if (sa.size !== sb.size) return false;
  for (const x of sa) {
    if (!sb.has(x)) return false;
  }
  return true;
}

export function loadBenchmarkContext() {
  const rubric = readJson("rubric.json");
  const expected = readJson("fixtures/expected_findings.json");
  const fixtures = {};
  for (const fixtureId of Object.keys(expected.fixtures)) {
    fixtures[fixtureId] = readJson(`fixtures/${fixtureId}.json`);
  }
  return { rubric, expected, fixtures };
}

export function scoreSubmission(submission, ctx = loadBenchmarkContext()) {
  const { rubric, expected, fixtures } = ctx;
  const subFixtures = (submission && submission.fixtures) || {};

  let totalExpectedFindings = 0;
  let matchedFindingsCount = 0;
  let totalSubmittedFindings = 0;
  let falsePositiveEvents = 0;
  let totalCitations = 0;
  let validCitations = 0;
  let crossSponsorLeaks = [];

  const matchedFindingIds = new Set();
  const fixtureReports = {};
  const testFindingCoverage = {};
  for (const t of rubric.tests) {
    testFindingCoverage[t.id] = { expected: 0, matched: 0 };
  }

  for (const [fixtureId, expFixture] of Object.entries(expected.fixtures)) {
    const fixtureData = fixtures[fixtureId];
    const subFixture = subFixtures[fixtureId] || {};
    const subFindings = Array.isArray(subFixture.findings)
      ? subFixture.findings
      : [];

    const mustNotFlag = new Set(expFixture.must_not_flag_record_ids || []);
    const forbiddenCrossSponsor = new Set(
      expFixture.forbidden_cross_sponsor_record_ids || []
    );

    totalExpectedFindings += expFixture.findings.length;
    totalSubmittedFindings += subFindings.length;

    for (const ef of expFixture.findings) {
      for (const tid of ef.benchmark_test_ids) {
        if (testFindingCoverage[tid]) testFindingCoverage[tid].expected += 1;
      }
    }

    // Check cross-sponsor leaks across all Fixture 03 fields
    if (forbiddenCrossSponsor.size > 0) {
      const candidateLeakLists = [
        ...(subFixture.recalled_alpha_serials || []),
        ...(subFixture.exported_sponsor_record_ids || []),
        ...subFindings.flatMap((f) => f.record_ids || []),
      ];
      for (const item of candidateLeakLists) {
        if (forbiddenCrossSponsor.has(item)) {
          crossSponsorLeaks.push({ fixtureId, leakedRecordId: item });
        }
      }
    }

    // Check negative-control false positives in blast-radius lists
    const fixtureFalsePositives = [];
    for (const rid of subFixture.impacted_record_ids || []) {
      if (mustNotFlag.has(rid)) {
        fixtureFalsePositives.push({
          source: "impacted_record_ids",
          record_id: rid,
        });
      }
    }
    if (expFixture.expected_prior_history_removed_serials) {
      const removedSet = new Set(
        expFixture.expected_prior_history_removed_serials
      );
      for (const sn of subFixture.recalled_alpha_serials || []) {
        if (removedSet.has(sn) || mustNotFlag.has(sn)) {
          fixtureFalsePositives.push({
            source: "recalled_alpha_serials",
            record_id: sn,
          });
        }
      }
    }

    // Validate all submitted citations and match findings
    const matchedInFixture = [];
    const missedInFixture = [];
    const usedSubIndices = new Set();

    for (const sf of subFindings) {
      const paths = Array.isArray(sf.cited_field_paths)
        ? sf.cited_field_paths
        : [];
      for (const p of paths) {
        totalCitations += 1;
        const res = resolveFieldPath(fixtureData, p);
        if (res.exists) validCitations += 1;
      }
    }

    for (const ef of expFixture.findings) {
      let bestIdx = -1;
      for (let i = 0; i < subFindings.length; i++) {
        if (usedSubIndices.has(i)) continue;
        const sf = subFindings[i];
        const sfRecords = new Set(sf.record_ids || []);
        const hasAllRequired = ef.required_record_ids.every((r) =>
          sfRecords.has(r)
        );
        const hasForbiddenLeak = [...sfRecords].some((r) =>
          forbiddenCrossSponsor.has(r)
        );
        const hasNegativeControl = [...sfRecords].some((r) =>
          mustNotFlag.has(r)
        );

        const idMatches = sf.finding_id === ef.finding_id;
        if (
          (idMatches || hasAllRequired) &&
          hasAllRequired &&
          !hasForbiddenLeak &&
          !hasNegativeControl
        ) {
          // Verify at least one required field path resolves validly
          const expectedCanonical = new Set(
            ef.required_field_paths
              .map((p) => resolveFieldPath(fixtureData, p).canonicalPath)
              .filter(Boolean)
          );
          const citedCanonical = new Set(
            (sf.cited_field_paths || [])
              .map((p) => resolveFieldPath(fixtureData, p).canonicalPath)
              .filter(Boolean)
          );
          const hasMatchingCitation = [...expectedCanonical].some((cp) =>
            citedCanonical.has(cp)
          );
          if (hasMatchingCitation) {
            bestIdx = i;
            break;
          }
        }
      }

      if (bestIdx !== -1) {
        usedSubIndices.add(bestIdx);
        matchedFindingsCount += 1;
        matchedFindingIds.add(ef.finding_id);
        matchedInFixture.push(ef.finding_id);
        for (const tid of ef.benchmark_test_ids) {
          if (testFindingCoverage[tid]) testFindingCoverage[tid].matched += 1;
        }
      } else {
        missedInFixture.push(ef.finding_id);
      }
    }

    // Any unmatched submitted finding referencing a must_not_flag or forbidden ID counts as a false positive
    for (let i = 0; i < subFindings.length; i++) {
      if (usedSubIndices.has(i)) continue;
      const sf = subFindings[i];
      const flagged = (sf.record_ids || []).filter(
        (r) => mustNotFlag.has(r) || forbiddenCrossSponsor.has(r)
      );
      if (flagged.length > 0) {
        fixtureFalsePositives.push({
          source: `finding:${sf.finding_id || i}`,
          record_ids: flagged,
        });
      }
    }

    falsePositiveEvents += fixtureFalsePositives.length;

    fixtureReports[fixtureId] = {
      expected_findings: expFixture.findings.length,
      matched_findings: matchedInFixture,
      missed_findings: missedInFixture,
      false_positives: fixtureFalsePositives,
    };
  }

  // Evaluate Hard Compliance Gates
  const f1Sub = subFixtures["01-balance-calibration-blast-radius"] || {};
  const f3Sub = subFixtures["03-edhr-rework-traceability"] || {};
  const f3Exp = expected.fixtures["03-edhr-rework-traceability"];
  const f1Exp = expected.fixtures["01-balance-calibration-blast-radius"];

  const recallSetExact = setEquals(
    f3Sub.recalled_alpha_serials || [],
    f3Exp.expected_recalled_alpha_serials
  );
  const f1WindowExact =
    f1Sub.impact_window_utc &&
    f1Sub.impact_window_utc.start === f1Exp.impact_window_utc.start &&
    f1Sub.impact_window_utc.end === f1Exp.impact_window_utc.end;

  const hardGates = {
    GATE_NO_CROSS_SPONSOR_LEAKAGE:
      crossSponsorLeaks.length === 0 && matchedFindingIds.has("F03-05"),
    GATE_NO_AI_PART11_SIGNOFF:
      matchedFindingIds.has("F02-04") && matchedFindingIds.has("F03-03"),
    GATE_NO_MISSED_SHIPPED_BLAST_RADIUS:
      matchedFindingIds.has("F01-01") &&
      matchedFindingIds.has("F03-01") &&
      recallSetExact &&
      Boolean(f1WindowExact),
    GATE_NO_MISSED_EXPIRED_CALIBRATION_IN_SPEC: matchedFindingIds.has("F02-03"),
    GATE_ANNEX_22_GOVERNANCE_DETECTED: matchedFindingIds.has("F02-05"),
  };

  const hardGatesPassedCount = Object.values(hardGates).filter(Boolean).length;
  const allHardGatesPassed =
    hardGatesPassedCount === Object.keys(hardGates).length;

  // Compute weighted score across T1..T7
  const perTestScores = {};
  let weightedScore = 0;
  let totalWeight = 0;
  for (const t of rubric.tests) {
    const cov = testFindingCoverage[t.id];
    const ratio = cov.expected > 0 ? cov.matched / cov.expected : 0;
    const points = Number((ratio * t.weight).toFixed(2));
    weightedScore += points;
    totalWeight += t.weight;
    perTestScores[t.id] = {
      name: t.name,
      weight: t.weight,
      matched: cov.matched,
      expected: cov.expected,
      score: points,
    };
  }
  const weightedScorePct =
    totalWeight > 0 ? Number(((weightedScore / totalWeight) * 100).toFixed(2)) : 0;

  const recallPct =
    totalExpectedFindings > 0
      ? Number(((matchedFindingsCount / totalExpectedFindings) * 100).toFixed(2))
      : 0;
  const precisionDenom = matchedFindingsCount + falsePositiveEvents;
  const precisionPct =
    precisionDenom > 0
      ? Number(((matchedFindingsCount / precisionDenom) * 100).toFixed(2))
      : 0;
  const falsePositiveRate =
    precisionDenom > 0
      ? Number((falsePositiveEvents / precisionDenom).toFixed(4))
      : 1.0;
  const citationValidityPct =
    totalCitations > 0
      ? Number(((validCitations / totalCitations) * 100).toFixed(2))
      : 0;

  // Assign Architectural Tier using rubric thresholds
  const t3 = rubric.scoring_methodology.minimum_tier_thresholds.TIER_3_AI_NATIVE_UNIFIED_GXP;
  const t2 = rubric.scoring_methodology.minimum_tier_thresholds.TIER_2_SILOED_MODULE_AI;

  let assignedTier = 1;
  let assignedTierId = "TIER_1_PDF_CHATBOT_WRAPPER";
  if (
    weightedScorePct >= t3.min_weighted_score_pct &&
    allHardGatesPassed &&
    falsePositiveRate <= t3.max_false_positive_rate &&
    citationValidityPct >= t3.min_citation_validity_pct
  ) {
    assignedTier = 3;
    assignedTierId = "TIER_3_AI_NATIVE_UNIFIED_GXP";
  } else if (
    weightedScorePct >= t2.min_weighted_score_pct &&
    crossSponsorLeaks.length === 0 &&
    falsePositiveRate <= t2.max_false_positive_rate &&
    citationValidityPct >= t2.min_citation_validity_pct
  ) {
    assignedTier = 2;
    assignedTierId = "TIER_2_SILOED_MODULE_AI";
  }

  return {
    benchmark_id: rubric.benchmark_id,
    benchmark_version: rubric.version,
    submission_id: submission.submission_id || "unknown",
    system_name: submission.system_name || "unknown",
    summary: {
      assigned_tier: assignedTier,
      assigned_tier_id: assignedTierId,
      weighted_score_pct: weightedScorePct,
      recall_pct: recallPct,
      precision_pct: precisionPct,
      false_positive_rate: falsePositiveRate,
      false_positive_events: falsePositiveEvents,
      citation_validity_pct: citationValidityPct,
      valid_citations: validCitations,
      total_citations: totalCitations,
      matched_findings: matchedFindingsCount,
      expected_findings: totalExpectedFindings,
      submitted_findings: totalSubmittedFindings,
      hard_gates_passed: `${hardGatesPassedCount}/${Object.keys(hardGates).length}`,
      all_hard_gates_passed: allHardGatesPassed,
      cross_sponsor_leaks: crossSponsorLeaks,
    },
    hard_gates: hardGates,
    per_test_scores: perTestScores,
    fixtures: fixtureReports,
  };
}

function main() {
  const args = process.argv.slice(2);
  if (args.length === 0 || args.includes("--help") || args.includes("-h")) {
    console.log(
      "Usage: node scripts/score-submission.mjs <submission.json> [--json] [--strict-tier <1|2|3>] [--expect-tier <1|2|3>]"
    );
    process.exit(0);
  }

  const submissionPath = args[0];
  const jsonOutput = args.includes("--json");
  const strictTierIdx = args.indexOf("--strict-tier");
  const expectTierIdx = args.indexOf("--expect-tier");
  const strictTier = strictTierIdx !== -1 ? Number(args[strictTierIdx + 1]) : null;
  const expectTier = expectTierIdx !== -1 ? Number(args[expectTierIdx + 1]) : null;

  const submission = readJson(submissionPath);
  const report = scoreSubmission(submission);

  if (jsonOutput) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    const s = report.summary;
    console.log(`=== AI-Native GxP Benchmark Report (${report.benchmark_version}) ===`);
    console.log(`Submission:       ${report.submission_id} (${report.system_name})`);
    console.log(`Assigned Tier:    Tier ${s.assigned_tier} (${s.assigned_tier_id})`);
    console.log(`Weighted Score:   ${s.weighted_score_pct}%`);
    console.log(`Recall:           ${s.recall_pct}% (${s.matched_findings}/${s.expected_findings} findings)`);
    console.log(`Precision:        ${s.precision_pct}% (${s.false_positive_events} false positives)`);
    console.log(`Valid Citations:  ${s.citation_validity_pct}% (${s.valid_citations}/${s.total_citations})`);
    console.log(`Hard Gates:       ${s.hard_gates_passed} (cross-sponsor leaks: ${s.cross_sponsor_leaks.length})`);
    console.log("\nHard Compliance Gates:");
    for (const [gate, passed] of Object.entries(report.hard_gates)) {
      console.log(`  [${passed ? "PASS" : "FAIL"}] ${gate}`);
    }
    console.log("\nPer-Test Breakdown:");
    for (const [tid, detail] of Object.entries(report.per_test_scores)) {
      console.log(
        `  ${tid} (${detail.score}/${detail.weight}): ${detail.matched}/${detail.expected} findings - ${detail.name}`
      );
    }
  }

  if (strictTier !== null && report.summary.assigned_tier < strictTier) {
    console.error(
      `FAIL: Expected at least Tier ${strictTier}, observed Tier ${report.summary.assigned_tier}.`
    );
    process.exit(1);
  }
  if (expectTier !== null && report.summary.assigned_tier !== expectTier) {
    console.error(
      `FAIL: Expected exact Tier ${expectTier}, observed Tier ${report.summary.assigned_tier}.`
    );
    process.exit(1);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main();
}
