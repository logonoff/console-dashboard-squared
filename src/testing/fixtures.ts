/**
 * Shared domain fixtures for unit tests. Every factory returns a fully-typed
 * value with sensible defaults; pass a partial to override individual fields.
 */

import { REPOSITORIES } from "@/lib/ci/repository";
import type {
  Analysis,
  Build,
  CaseResult,
  CrpTimingAttempt,
  CrpTimingResult,
  JobRef,
  QeAgentRunArtifacts,
  RunResult,
  SuiteResult,
  SuiteStat,
} from "@/lib/ci/types";

export const consoleRepo = REPOSITORIES["openshift/console"];

export const jobRef = (overrides: Partial<JobRef> = {}): JobRef => ({
  branch: "main",
  suffix: "e2e-gcp-console",
  name: "pull-ci-openshift-console-main-e2e-gcp-console",
  lastRunIso: "2026-11-24T10:00:00Z",
  ...overrides,
});

export const build = (overrides: Partial<Build> = {}): Build => {
  const id = overrides.id ?? "2097545731324776448";
  const jobName = overrides.jobName ?? jobRef().name;
  const prNumber =
    overrides.prNumber === undefined ? 17_149 : overrides.prNumber;
  return {
    id,
    jobName,
    result: "FAILURE",
    startedIso: "2026-11-24T10:00:00.000Z",
    startedMs: Date.parse("2026-11-24T10:00:00.000Z"),
    durationMs: 1000,
    prNumber,
    prTitle: "Fix the thing",
    prAuthor: "someone",
    baseRef: "main",
    objectPrefix: `pr-logs/pull/openshift_console/${prNumber ?? 0}/${jobName}/${id}/`,
    spyglassUrl: `https://prow.ci.openshift.org/view/gs/test-platform-results-public/pr-logs/pull/openshift_console/${prNumber ?? 0}/${jobName}/${id}`,
    ...overrides,
  };
};

export const caseResult = (
  overrides: Partial<CaseResult> = {},
): CaseResult => ({
  name: "renders the masthead",
  classname: null,
  outcome: "pass",
  attempts: 1,
  flaked: false,
  failureType: null,
  failureMessage: null,
  timeSec: 1.5,
  ...overrides,
});

export const suiteResult = (
  overrides: Partial<SuiteResult> = {},
): SuiteResult => {
  const cases = overrides.cases ?? [caseResult()];
  return {
    name: "console/crud/other-routes.spec.ts",
    file: null,
    origin: "test",
    ran: cases.some((c) => c.outcome !== "skip"),
    counts: {
      total: cases.length,
      passed: cases.filter((c) => c.outcome === "pass").length,
      failed: cases.filter((c) => c.outcome === "fail").length,
      skipped: cases.filter((c) => c.outcome === "skip").length,
      flaked: cases.filter((c) => c.flaked).length,
    },
    ...overrides,
    cases,
  };
};

export const qeArtifacts = (
  overrides: Partial<QeAgentRunArtifacts> = {},
): QeAgentRunArtifacts => ({
  manifestPath:
    "pr-logs/pull/openshift_console/1/job/1/artifacts/e2e-gcp-console/openshift-console-qe-agent/artifacts/console-flake-result.json",
  analysisPath: null,
  patchPath: null,
  evidenceDirPath: null,
  classification: [],
  targets: [],
  patchFile: null,
  verificationStatus: null,
  verifiedRuns: null,
  reason: null,
  testedCommit: null,
  historyStatus: null,
  schemaVersion: 1,
  jobName: null,
  patchContent: null,
  analysisMd: null,
  ...overrides,
});

export const runResult = (overrides: Partial<RunResult> = {}): RunResult => ({
  buildId: "2097545731324776448",
  startedIso: "2026-11-24T10:00:00.000Z",
  prowResult: "FAILURE",
  status: "analyzed",
  sourcePaths: ["artifacts/e2e-gcp-console/junit-playwright.xml"],
  suites: [suiteResult()],
  ...overrides,
});

export const suiteStat = (overrides: Partial<SuiteStat> = {}): SuiteStat => {
  const appearedIn = overrides.appearedIn ?? 10;
  const failedIn = overrides.failedIn ?? 3;
  const flakedIn = overrides.flakedIn ?? 2;
  const name = overrides.name ?? "console/crud/other-routes.spec.ts";
  return {
    name,
    searchTerm: name,
    origin: "test",
    appearedIn,
    failedIn,
    flakedIn,
    failureRate: appearedIn === 0 ? 0 : failedIn / appearedIn,
    flakeRate: appearedIn === 0 ? 0 : flakedIn / appearedIn,
    unhealthyRate: appearedIn === 0 ? 0 : (failedIn + flakedIn) / appearedIn,
    impact: failedIn + flakedIn,
    topCases: [],
    failingBuildIds: [],
    distinctPRs: 3,
    totalPRs: 5,
    cells: {},
    branches: ["main"],
    ...overrides,
  };
};

export const analysis = (overrides: Partial<Analysis> = {}): Analysis => {
  const builds = overrides.builds ?? [build()];
  return {
    job: jobRef(),
    windowDays: 14,
    windowStartIso: "2026-11-10T00:00:00.000Z",
    windowEndIso: "2026-11-24T00:00:00.000Z",
    builds,
    runs: builds.map((b) => runResult({ buildId: b.id })),
    suites: [suiteStat()],
    counts: {
      total: builds.length,
      analyzed: builds.length,
      noArtifact: 0,
      excluded: 0,
      errored: 0,
    },
    generatedAtIso: "2026-11-24T12:00:00.000Z",
    ...overrides,
  };
};

export const crpAttempt = (
  overrides: Partial<CrpTimingAttempt> = {},
): CrpTimingAttempt => ({
  retry: 0,
  sourcePath: "artifacts/e2e-gcp-console/crp-blame/crp-timings.json",
  loads: [
    [
      { name: "first-paint", duration: 120 },
      { name: "interactive", duration: 340 },
    ],
  ],
  ...overrides,
});

export const crpTimingResult = (
  overrides: Partial<CrpTimingResult> = {},
): CrpTimingResult => ({
  buildId: "2097545731324776448",
  status: "analyzed",
  attempts: [crpAttempt()],
  ...overrides,
});
