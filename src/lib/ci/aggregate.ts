/**
 * Aggregate RunResult[] into SuiteStat[] and the full Analysis object.
 *
 * Denominator rules (see plan for rationale):
 *   - Only SUCCESS / FAILURE builds are eligible.
 *   - Of those, only status === "analyzed" runs contribute to any denominator.
 *   - A suite's denominator (appearedIn) counts runs where the suite appeared
 *     AND ran (>=1 non-skipped case).
 *   - failedIn = runs where >=1 case had final outcome "fail"
 *   - flakedIn = runs with no hard failure but >=1 flaked case
 *   - failedIn and flakedIn are mutually exclusive; unhealthyRate <= 1.
 *
 * QE-agent join: each run's qeAgent artifacts (console only) are narrowed to
 * the suite via the manifest's spec fields, producing SuiteStat.qeAgent with
 * analyzedIn (suite in classification[]), patchRuns (patch targets the
 * suite), and the newest-first per-run details.
 */

import type { Repository } from "./repository";
import { branchFromJobName as repoBranchFromJobName } from "./repository";
import type {
  Analysis,
  Build,
  BuildId,
  CellState,
  FailureMessageBucket,
  JobRef,
  QeAgentSuiteRun,
  RunResult,
  SuiteStat,
  TopCase,
} from "./types";

const TOP_CASES = 5;
const TOP_MESSAGES_PER_CASE = 3;
const SAMPLE_FAILING_RUNS = 5;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function cellState(run: RunResult, suiteName: string): CellState {
  if (
    run.status === "excluded" ||
    run.status === "no-artifact" ||
    run.status === "error"
  ) {
    return "nodata";
  }
  const suite = run.suites.find((s) => s.name === suiteName);
  if (!suite) {
    return "absent";
  }
  if (!suite.ran) {
    return "skip";
  }
  if (suite.counts.failed > 0) {
    return "fail";
  }
  if (suite.counts.flaked > 0) {
    return "flake";
  }
  return "pass";
}

function topMessages(messages: string[]): FailureMessageBucket[] {
  const freq = new Map<string, number>();
  for (const m of messages) {
    // Normalise line endings and collapse multi-spaces for bucketing
    const key = m.replaceAll(/\s+/g, " ").trim();
    freq.set(key, (freq.get(key) ?? 0) + 1);
  }
  return [...freq.entries()]
    .toSorted((a, b) => b[1] - a[1])
    .slice(0, TOP_MESSAGES_PER_CASE)
    .map(([message, count]) => ({ message, type: null, count }));
}

// ---------------------------------------------------------------------------
// Main aggregation
// ---------------------------------------------------------------------------

export function aggregate(
  job: JobRef,
  unorderedBuilds: Build[],
  runs: RunResult[],
  windowDays: number,
  repo: Repository,
): Analysis {
  // Aggregate mode concatenates one newest-first array per branch job, so the
  // combined array is not in time order. Matrix columns, failingBuildIds and
  // the QE-agent run list all document a newest-first contract.
  const builds = unorderedBuilds.toSorted((a, b) => b.startedMs - a.startedMs);
  const now = new Date();
  const cutoffMs = now.getTime() - windowDays * 24 * 60 * 60 * 1000;

  const windowStartIso = new Date(cutoffMs).toISOString();
  const windowEndIso = now.toISOString();

  // Indexed by buildId for O(1) lookup
  const runByBuildId = new Map<BuildId, RunResult>(
    runs.map((r) => [r.buildId, r]),
  );

  // Count categories
  let analyzed = 0;
  let noArtifact = 0;
  let excluded = 0;
  let errored = 0;
  for (const r of runs) {
    if (r.status === "analyzed") {
      analyzed += 1;
    } else if (r.status === "no-artifact") {
      noArtifact += 1;
    } else if (r.status === "excluded") {
      excluded += 1;
    } else {
      errored += 1;
    }
  }

  // Collect all suite names that appear in at least one analyzed run
  const analyzedRuns = runs.filter((r) => r.status === "analyzed");
  const suiteNames = new Set<string>();
  for (const r of analyzedRuns) {
    for (const s of r.suites) {
      suiteNames.add(s.name);
    }
  }

  const suiteStats: SuiteStat[] = [];

  for (const suiteName of suiteNames) {
    let appearedIn = 0;
    let failedIn = 0;
    let flakedIn = 0;
    const cells: Record<BuildId, CellState> = {};
    const failingBuildIds: BuildId[] = [];
    const unhealthyPRs = new Set<number>(); // PRs with ≥1 unhealthy run
    const totalPRSet = new Set<number>(); // PRs where suite ran at all
    const branchSet = new Set<string>(); // branches where suite ran
    // For topCases: keyed by (name, classname) — junit dedup groups cases on
    // that pair, so a bare name key would count two same-named cases in one
    // run as two runs and render "failed in 2/1 runs".
    const caseFailures = new Map<
      string,
      { name: string; failedIn: number; messages: string[] }
    >();
    // QE-agent runs mentioning this suite (analyzed or patch-targeted)
    const qeRuns: QeAgentSuiteRun[] = [];

    // Derive searchTerm (file attr if present, else name)
    let searchTerm = suiteName;

    for (const build of builds) {
      const run = runByBuildId.get(build.id);
      if (!run) {
        cells[build.id] = "nodata";
        continue;
      }
      cells[build.id] = cellState(run, suiteName);

      // QE-agent join — independent of junit status; runs are newest-first
      const qe = run.qeAgent;
      if (qe) {
        const cls = qe.classification.filter((c) => c.spec === suiteName);
        const targeted = qe.targets.some((t) => t.spec === suiteName);
        if (cls.length > 0 || targeted) {
          qeRuns.push({
            buildId: build.id,
            startedIso: build.startedIso,
            spyglassUrl: build.spyglassUrl,
            prNumber: build.prNumber,
            classifications: cls,
            hasPatch: targeted && qe.patchPath !== null,
            verificationStatus: qe.verificationStatus,
            verifiedRuns: qe.verifiedRuns,
            reason: qe.reason,
            testedCommit: qe.testedCommit,
            manifestPath: qe.manifestPath,
            analysisPath: qe.analysisPath,
            patchPath: qe.patchPath,
            evidenceDirPath: qe.evidenceDirPath,
            patchContent: targeted ? qe.patchContent : null,
          });
        }
      }

      if (run.status !== "analyzed") {
        continue;
      }
      const suite = run.suites.find((s) => s.name === suiteName);
      if (!suite) {
        continue;
      }

      // Grab searchTerm from first suite with a file attr
      if (searchTerm === suiteName && suite.file) {
        searchTerm = suite.file;
      }

      if (!suite.ran) {
        continue;
      } // entirely skipped — excluded from denominator
      appearedIn += 1;
      if (build.prNumber !== null) {
        totalPRSet.add(build.prNumber);
      }
      const branch = repoBranchFromJobName(repo, build.jobName);
      if (branch) {
        branchSet.add(branch);
      }

      const hasHardFail = suite.counts.failed > 0;
      const hasFlake = suite.counts.flaked > 0;

      if (hasHardFail) {
        failedIn += 1;
        if (build.prNumber !== null) {
          unhealthyPRs.add(build.prNumber);
        }
        if (failingBuildIds.length < SAMPLE_FAILING_RUNS) {
          failingBuildIds.push(build.id);
        }
        // Accumulate per-case failure messages
        for (const c of suite.cases) {
          if (c.outcome === "fail") {
            const key = `${c.name}\0${c.classname ?? ""}`;
            let entry = caseFailures.get(key);
            if (!entry) {
              entry = { name: c.name, failedIn: 0, messages: [] };
              caseFailures.set(key, entry);
            }
            entry.failedIn += 1;
            if (c.failureMessage) {
              entry.messages.push(c.failureMessage);
            }
          }
        }
      } else if (hasFlake) {
        flakedIn += 1;
        if (build.prNumber !== null) {
          unhealthyPRs.add(build.prNumber);
        }
      }
    }

    if (appearedIn === 0) {
      continue;
    } // never ran in any build

    const failureRate = failedIn / appearedIn;
    const flakeRate = flakedIn / appearedIn;
    const unhealthyRate = (failedIn + flakedIn) / appearedIn;
    const impact = failedIn + flakedIn;

    // Build topCases sorted by failedIn desc
    const topCases: TopCase[] = [...caseFailures.values()]
      .toSorted((a, b) => b.failedIn - a.failedIn)
      .slice(0, TOP_CASES)
      .map((data) => ({
        name: data.name,
        failedIn: data.failedIn,
        messages: topMessages(data.messages),
      }));

    const origin =
      analyzedRuns.flatMap((r) => r.suites).find((s) => s.name === suiteName)
        ?.origin ?? "test";

    suiteStats.push({
      name: suiteName,
      searchTerm,
      origin,
      appearedIn,
      failedIn,
      flakedIn,
      failureRate,
      flakeRate,
      unhealthyRate,
      impact,
      topCases,
      failingBuildIds,
      distinctPRs: unhealthyPRs.size,
      totalPRs: totalPRSet.size,
      cells,
      branches: [...branchSet].toSorted(),
      ...(qeRuns.length > 0
        ? {
            qeAgent: {
              analyzedIn: qeRuns.filter((r) => r.classifications.length > 0)
                .length,
              patchRuns: qeRuns.filter((r) => r.hasPatch).length,
              runs: qeRuns,
            },
          }
        : {}),
    });
  }

  // Default sort: impact desc, unhealthyRate desc
  const sortedStats = suiteStats.toSorted(
    (a, b) => b.impact - a.impact || b.unhealthyRate - a.unhealthyRate,
  );

  return {
    job,
    windowDays,
    windowStartIso,
    windowEndIso,
    builds,
    runs,
    suites: sortedStats,
    counts: { total: runs.length, analyzed, noArtifact, excluded, errored },
    generatedAtIso: now.toISOString(),
  };
}
