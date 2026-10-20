/**
 * Core domain types for the CI Watcher dashboard.
 *
 * Build IDs are 19-digit Snowflake-like values that exceed Number.MAX_SAFE_INTEGER.
 * They are always kept as strings; BigInt is used only for numeric comparisons
 * in pagination logic.
 */

export type BuildId = string;
export type ProwResult =
  | "SUCCESS"
  | "FAILURE"
  | "PENDING"
  | "ABORTED"
  | "ERROR";

// ---------------------------------------------------------------------------
// Catalog
// ---------------------------------------------------------------------------

export interface JobRef {
  /** e.g. "release-5.0" | "main" */
  branch: string;
  /** e.g. "e2e-gcp-console" */
  suffix: string;
  /** full prow job name, e.g. "pull-ci-openshift-console-release-5.0-e2e-gcp-console" */
  name: string;
  /** ISO timestamp of the most recent run seen in the directory listing */
  lastRunIso: string | null;
}

export interface BranchEntry {
  id: string; // "release-5.0" | "main"
  jobs: JobRef[];
}

// ---------------------------------------------------------------------------
// Builds (prow job-history)
// ---------------------------------------------------------------------------

export interface Build {
  id: BuildId;
  jobName: string;
  result: ProwResult;
  startedIso: string;
  startedMs: number;
  durationMs: number;
  prNumber: number | null;
  prTitle: string | null;
  prAuthor: string | null;
  baseRef: string;
  /**
   * GCS object prefix for this run, without leading slash.
   * e.g. "pr-logs/pull/openshift_console/17149/pull-ci-openshift-console-release-5.0-e2e-gcp-console/2097545731324776448/"
   */
  objectPrefix: string;
  spyglassUrl: string;
}

// ---------------------------------------------------------------------------
// junit parsing
// ---------------------------------------------------------------------------

export type CaseOutcome = "pass" | "fail" | "skip";

export interface CaseResult {
  name: string;
  classname: string | null;
  /** Final outcome after retry dedup (last attempt wins) */
  outcome: CaseOutcome;
  /** Number of <testcase> elements for this (suite, name) group */
  attempts: number;
  /**
   * True when attempts > 1 AND final outcome is "pass" AND at least one
   * earlier attempt failed. Indicates a Playwright retry.
   */
  flaked: boolean;
  failureType: string | null;
  /** Trimmed, ANSI-stripped, newlines-collapsed, truncated to 300 chars */
  failureMessage: string | null;
  timeSec: number;
}

/** "test" = real test suites; "ci-operator" = ci-operator step graph noise */
export type SuiteOrigin = "test" | "ci-operator";

export interface SuiteResult {
  /**
   * <testsuite name="…"> — spec path for playwright, package for Go,
   * describe block for jest/mocha.
   */
  name: string;
  /** file attr from Root Suite when present (Mocha/Cypress) */
  file: string | null;
  origin: SuiteOrigin;
  cases: CaseResult[];
  counts: {
    total: number;
    passed: number;
    failed: number;
    skipped: number;
    flaked: number;
  };
  /**
   * True when >=1 non-skipped case exists.
   * Used as the denominator gate — all-skipped suites are excluded.
   */
  ran: boolean;
}

// ---------------------------------------------------------------------------
// QE-agent artifacts (console only)
// ---------------------------------------------------------------------------

/**
 * One entry of console-flake-result.json `classification[]` — a failing test
 * the QE agent analyzed. `spec` equals the junit suite name (spec path).
 */
export interface QeAgentClassificationEntry {
  /** e.g. "test_defect" | "product_defect" */
  classification: string;
  /** Failing test case title */
  name: string;
  observedFlaky: boolean;
  /** e.g. "dev-console" | "console" */
  project: string | null;
  /** Junit suite name (spec path) this entry belongs to */
  spec: string;
}

/** One entry of console-flake-result.json `targets[]` — specs the patch fixes. */
export interface QeAgentTarget {
  name: string;
  project: string | null;
  spec: string;
}

/** Fields parsed from console-flake-result.json. */
export type QeAgentResultFields = Pick<
  QeAgentRunArtifacts,
  | "classification"
  | "targets"
  | "patchFile"
  | "verificationStatus"
  | "verifiedRuns"
  | "reason"
  | "testedCommit"
  | "historyStatus"
  | "schemaVersion"
  | "jobName"
>;

/** QE-agent artifacts attached to a single analyzed run. */
export interface QeAgentRunArtifacts {
  /** Full GCS object path of console-flake-result.json */
  manifestPath: string;
  /** Full GCS object path of the markdown analysis, when present */
  analysisPath: string | null;
  /** Full GCS object path of the fix patch, when present */
  patchPath: string | null;
  /** Full GCS object path of the evidence directory (trailing slash) */
  evidenceDirPath: string | null;
  classification: QeAgentClassificationEntry[];
  targets: QeAgentTarget[];
  /** Patch filename recorded in the manifest, even when absent from the listing */
  patchFile: string | null;
  /** e.g. "unverified" | "verified" */
  verificationStatus: string | null;
  verifiedRuns: number | null;
  /** Why verification did not succeed, when recorded */
  reason: string | null;
  testedCommit: string | null;
  historyStatus: string | null;
  schemaVersion: number | null;
  jobName: string | null;
  /** Raw patch text when the patch object was downloaded */
  patchContent: string | null;
  /** Raw analysis markdown when the object was downloaded */
  analysisMd: string | null;
}

// ---------------------------------------------------------------------------
// Run results
// ---------------------------------------------------------------------------

export type RunStatus =
  | "analyzed" // suites present and parsed
  | "no-artifact" // build completed but no junit found
  | "excluded" // PENDING / ABORTED / ERROR — not fetched at all
  | "error"; // fetch or parse error

export interface RunResult {
  buildId: BuildId;
  startedIso: string;
  prowResult: ProwResult;
  status: RunStatus;
  /** Relative GCS paths of the junit files actually parsed */
  sourcePaths: string[];
  suites: SuiteResult[];
  /** QE-agent artifacts for this run, when present (console repo only) */
  qeAgent?: QeAgentRunArtifacts;
  /** Non-fatal error while fetching QE-agent artifacts */
  qeAgentError?: string;
  error?: string;
}

/** CRP-blame durations are recorded in milliseconds for each repeated page load. */
export interface CrpTiming {
  name: string;
  duration: number;
}

export interface CrpTimingAttempt {
  /** 0 = original attempt, 1+ = Playwright retry number. */
  retry: number;
  sourcePath: string;
  loads: CrpTiming[][];
}

export interface CrpTimingResult {
  buildId: BuildId;
  status: RunStatus;
  attempts: CrpTimingAttempt[];
  error?: string;
}

export interface CrpTimingAnalysis {
  builds: Build[];
  results: CrpTimingResult[];
}

// ---------------------------------------------------------------------------
// Heatmap cell
// ---------------------------------------------------------------------------

export type CellState =
  | "fail" // >=1 hard test failure (final outcome)
  | "flake" // no hard failure, but >=1 flaked case
  | "pass" // all cases passed
  | "skip" // suite present, entirely skipped
  | "absent" // suite not in this run's junit
  | "nodata"; // run excluded (PENDING / ABORTED / ERROR / no-artifact)

// ---------------------------------------------------------------------------
// Aggregated statistics
// ---------------------------------------------------------------------------

export interface FailureMessageBucket {
  message: string;
  type: string | null;
  count: number;
}

export interface TopCase {
  name: string;
  failedIn: number;
  messages: FailureMessageBucket[];
}

/** A single run's QE-agent data narrowed to one suite. */
export interface QeAgentSuiteRun {
  buildId: BuildId;
  startedIso: string;
  spyglassUrl: string;
  prNumber: number | null;
  /** Classification entries for this suite in this run */
  classifications: QeAgentClassificationEntry[];
  /** True when this run's patch targets this suite and the patch file exists */
  hasPatch: boolean;
  verificationStatus: string | null;
  verifiedRuns: number | null;
  reason: string | null;
  testedCommit: string | null;
  manifestPath: string;
  analysisPath: string | null;
  patchPath: string | null;
  evidenceDirPath: string | null;
  /** Raw patch text when this run's patch targets this suite */
  patchContent: string | null;
}

/** QE-agent data joined onto one suite across all runs. */
export interface QeAgentSuiteInfo {
  /** Runs where the suite appeared in classification[] */
  analyzedIn: number;
  /** Runs where the run's patch targets this suite */
  patchRuns: number;
  /** Newest-first runs where the suite was analyzed or targeted */
  runs: QeAgentSuiteRun[];
}

export interface SuiteStat {
  name: string;
  /**
   * Used for dptools `search` param. For playwright it equals `name`
   * (the spec path). For mocha/cypress it's the `file` attr when present.
   */
  searchTerm: string;
  origin: SuiteOrigin;
  /** Runs where the suite appeared AND ran (denominator) */
  appearedIn: number;
  /** Runs counted above where >=1 case had final outcome "fail" */
  failedIn: number;
  /** Runs counted above with no hard failure but >=1 flaked case */
  flakedIn: number;
  /** failedIn / appearedIn */
  failureRate: number;
  /** flakedIn / appearedIn */
  flakeRate: number;
  /** (failedIn + flakedIn) / appearedIn — the default displayed metric */
  unhealthyRate: number;
  /** failedIn + flakedIn — used for default sort */
  impact: number;
  topCases: TopCase[];
  /** Newest-first build IDs where the suite was hard-failed */
  failingBuildIds: BuildId[];
  /**
   * Distinct PR numbers where the suite had ≥1 unhealthy run (failed or flaked).
   * A high count relative to totalPRs indicates a flake; a low count (1-2)
   * suggests the failure tracks a specific PR's change.
   */
  distinctPRs: number;
  /**
   * Distinct PR numbers where the suite ran at all (denominator for distinctPRs).
   * Only counts builds with a non-null prNumber.
   */
  totalPRs: number;
  cells: Record<BuildId, CellState>;
  /**
   * Branches where this suite appeared and ran, derived from each build's jobName.
   * Single-element in normal mode; multi-element in aggregate mode.
   */
  branches: string[];
  /** QE-agent data joined onto this suite, when any run analyzed it */
  qeAgent?: QeAgentSuiteInfo;
}

// ---------------------------------------------------------------------------
// Full analysis
// ---------------------------------------------------------------------------

export interface Analysis {
  job: JobRef;
  windowDays: number;
  windowStartIso: string;
  windowEndIso: string;
  /** Newest → oldest — defines the column order in the matrix */
  builds: Build[];
  runs: RunResult[];
  suites: SuiteStat[];
  counts: {
    total: number;
    analyzed: number;
    noArtifact: number;
    excluded: number;
    errored: number;
  };
  generatedAtIso: string;
}

// ---------------------------------------------------------------------------
// Dev-version resolution
// ---------------------------------------------------------------------------

export type DevVersionVia = "sha" | "compare" | "override" | "unavailable";

export interface DevVersionResult {
  /** Numeric version string, e.g. "5.1" */
  version: string;
  /** Jira version name, e.g. "5.1.0" */
  jiraVersion: string;
  /** e.g. "release-5.1" */
  sourceBranch: string;
  resolvedVia: DevVersionVia;
}
