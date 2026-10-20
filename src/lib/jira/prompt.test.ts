import { describe, expect, it } from "vitest";
import { aggregate } from "@/lib/ci/aggregate";
import { REPOSITORIES } from "@/lib/ci/repository";
import type {
  Build,
  BuildId,
  CaseResult,
  JobRef,
  QeAgentRunArtifacts,
  RunResult,
  SuiteOrigin,
  SuiteResult,
} from "@/lib/ci/types";
import { actionableSuites, generateBulkTriagePrompt } from "./bulkPrompt";
import { generateBugPrompt } from "./prompt";

const repo = REPOSITORIES["openshift/console"];
const job: JobRef = {
  branch: "main",
  suffix: "e2e-gcp-console",
  name: "pull-ci-openshift-console-main-e2e-gcp-console",
  lastRunIso: null,
};
const devVersion = {
  version: "5.1",
  jiraVersion: "5.1.0",
  sourceBranch: "release-5.1",
  resolvedVia: "sha" as const,
};

const SUITE = "dev-console/cluster-customization.spec.ts";

// Three builds across two PRs (PR 17377 ran twice) — enough appearances and
// unhealthy PRs that the main suite is not filtered as low-sample.
const PR_NUMBERS = [17377, 17377, 17378];

const builds: Build[] = PR_NUMBERS.map((prNumber, i) => ({
  id: `211229266314631987${i}` as BuildId,
  jobName: job.name,
  result: "FAILURE",
  startedIso: `2026-10-19T0${i}:00:00Z`,
  startedMs: i + 1,
  durationMs: 1000,
  prNumber,
  prTitle: null,
  prAuthor: null,
  baseRef: "main",
  objectPrefix: `pr-logs/pull/openshift_console/${prNumber}/pull-ci-openshift-console-main-e2e-gcp-console/211229266314631987${i}/`,
  spyglassUrl: "https://prow.ci.openshift.org/view/gs/x",
}));

const suite: SuiteResult = {
  name: SUITE,
  file: null,
  origin: "test",
  cases: [
    {
      name: "DC-01-TC01",
      classname: null,
      outcome: "fail",
      attempts: 1,
      flaked: false,
      failureType: "AssertionError",
      failureMessage: "toBeHidden failed",
      timeSec: 5,
    },
  ],
  counts: { total: 1, passed: 0, failed: 1, skipped: 0, flaked: 0 },
  ran: true,
};

const qeAgent: QeAgentRunArtifacts = {
  manifestPath:
    "pr-logs/x/artifacts/e2e-gcp-console/openshift-console-qe-agent/artifacts/console-flake-result.json",
  analysisPath:
    "pr-logs/x/artifacts/e2e-gcp-console/openshift-console-qe-agent/artifacts/console-flake-analysis.md",
  patchPath:
    "pr-logs/x/artifacts/e2e-gcp-console/openshift-console-qe-agent/artifacts/console-flake-fix.patch",
  evidenceDirPath:
    "pr-logs/x/artifacts/e2e-gcp-console/openshift-console-qe-agent/artifacts/console-flake-evidence/",
  classification: [
    {
      classification: "test_defect",
      name: "DC-01-TC01",
      observedFlaky: true,
      project: "dev-console",
      spec: SUITE,
    },
  ],
  targets: [{ name: "DC-01-TC01", project: "dev-console", spec: SUITE }],
  patchFile: "console-flake-fix.patch",
  verificationStatus: "unverified",
  verifiedRuns: 0,
  reason: "lint failed",
  testedCommit: "9c2fd63734abb3a3a23e4c02ae27fcbf95962e1b",
  historyStatus: "unavailable",
  schemaVersion: 1,
  jobName: job.name,
  patchContent: "diff --git a/frontend/e2e/tests/dev-console/x.spec.ts",
  analysisMd: "# analysis",
};

const runs: RunResult[] = builds.map((build, i) => ({
  buildId: build.id,
  startedIso: build.startedIso,
  prowResult: "FAILURE",
  status: "analyzed",
  sourcePaths: ["junit-playwright.xml"],
  suites: [suite],
  ...(i === 0 ? { qeAgent } : {}),
}));

const analysis = aggregate(job, builds, runs, 14, repo);
const suiteStat = analysis.suites.find((s) => s.name === SUITE);

describe("generateBugPrompt with QE-agent patches", () => {
  it("embeds the patch facts and the fix-PR step", () => {
    expect(suiteStat?.qeAgent?.patchRuns).toBe(1);
    const { markdown } = generateBugPrompt({
      analysis,
      suite: suiteStat!,
      devVersion,
      repo,
    });

    expect(markdown).toContain("### QE-agent fix artifacts");
    expect(markdown).toContain("````diff");
    expect(markdown).toContain(
      "diff --git a/frontend/e2e/tests/dev-console/x.spec.ts",
    );
    expect(markdown).toContain("unverified — reason: lint failed");
    expect(markdown).toContain("## Step 4 — QE-agent fix proposal");
    expect(markdown).toContain(
      "Ask the user whether you should aggregate the results from the artifacts provided, suggest a fix, and automatically open a PR",
    );
    expect(markdown).toContain("## Step 5 — final report");
    expect(markdown).toContain("| Fix PR |");
    expect(markdown).toContain(
      "Never open a PR without explicit user approval (Step 4)",
    );
  });
});

describe("generateBulkTriagePrompt with QE-agent patches", () => {
  it("adds the QE fix column, artifact section, and renumbered steps", () => {
    const markdown = generateBulkTriagePrompt(analysis, devVersion, repo);

    expect(markdown).toContain("| QE fix |");
    expect(markdown).toContain(
      "1 patch run(s) (unverified — reason: lint failed)",
    );
    expect(markdown).toContain("## QE-agent fix artifacts");
    expect(markdown).toContain("### Row 1 —");
    expect(markdown).toContain("````diff");
    expect(markdown).toContain("### Step 5 — QE-agent fix proposals");
    expect(markdown).toContain("### Step 6 — final report");
    expect(markdown).toContain("| Fix PR |");
    expect(markdown).toContain(
      "Never open a PR without explicit user approval (Step 5)",
    );
  });
});

// ---------------------------------------------------------------------------
// Filter options — mirror the three dashboard ControlBar switches
// ---------------------------------------------------------------------------

function caseOf(name: string, outcome: "pass" | "fail"): CaseResult {
  return {
    name,
    classname: null,
    outcome,
    attempts: 1,
    flaked: false,
    failureType: outcome === "fail" ? "AssertionError" : null,
    failureMessage: outcome === "fail" ? "boom" : null,
    timeSec: 1,
  };
}

function suiteOf(
  name: string,
  origin: SuiteOrigin,
  cases: CaseResult[],
): SuiteResult {
  const failed = cases.filter((c) => c.outcome === "fail").length;
  return {
    name,
    file: null,
    origin,
    cases,
    counts: {
      total: cases.length,
      passed: cases.length - failed,
      failed,
      skipped: 0,
      flaked: 0,
    },
    ran: cases.length > 0,
  };
}

const LOW_SAMPLE = "dev-console/low-sample.spec.ts";
const SINGLE_PR = "dev-console/single-pr.spec.ts";
const CI_STEP = "step graph";
const HEALTHY = "dev-console/healthy.spec.ts";

const filterRuns: RunResult[] = builds.map((build, i) => ({
  buildId: build.id,
  startedIso: build.startedIso,
  prowResult: "FAILURE",
  status: "analyzed",
  sourcePaths: ["junit-playwright.xml"],
  suites: [
    // Actionable by default: 3 runs, 2 unhealthy PRs, has a QE-agent patch.
    suiteOf(SUITE, "test", [caseOf("DC-01-TC01", "fail")]),
    // Fails only in the two builds of PR 17377: 3 runs but 1 unhealthy PR —
    // low-sample via the distinctPRs rule.
    suiteOf(SINGLE_PR, "test", [caseOf("SP-01", i === 2 ? "pass" : "fail")]),
    // ci-operator step graph result — infrastructure steps, not a test suite.
    suiteOf(CI_STEP, "ci-operator", [caseOf("clone", "fail")]),
    // Healthy suite — below the 10% threshold, never actionable.
    suiteOf(HEALTHY, "test", [caseOf("H-01", "pass")]),
    // Present in the first run only: 1 appearance — low-sample via the
    // appearedIn rule.
    ...(i === 0
      ? [suiteOf(LOW_SAMPLE, "test", [caseOf("LS-01", "fail")])]
      : []),
  ],
  ...(i === 0 ? { qeAgent } : {}),
}));

const filterAnalysis = aggregate(job, builds, filterRuns, 14, repo);

describe("generateBulkTriagePrompt filter options", () => {
  it("hides low-sample, single-PR, ci-operator, and healthy suites by default", () => {
    const markdown = generateBulkTriagePrompt(filterAnalysis, devVersion, repo);

    expect(markdown).toContain(`\`${SUITE}\``);
    expect(markdown).not.toContain(`\`${LOW_SAMPLE}\``);
    expect(markdown).not.toContain(`\`${SINGLE_PR}\``);
    expect(markdown).not.toContain(`\`${CI_STEP}\``);
    expect(markdown).not.toContain(`\`${HEALTHY}\``);
    expect(markdown).toContain("low-sample & healthy suites hidden");
    expect(markdown).toContain("ci-operator step results hidden");
    expect(actionableSuites(filterAnalysis)).toHaveLength(1);
  });

  it("includes low-sample and single-PR suites with showLowSample", () => {
    const options = { showLowSample: true };
    const markdown = generateBulkTriagePrompt(
      filterAnalysis,
      devVersion,
      repo,
      options,
    );

    expect(markdown).toContain(`\`${SUITE}\``);
    expect(markdown).toContain(`\`${LOW_SAMPLE}\``);
    expect(markdown).toContain(`\`${SINGLE_PR}\``);
    expect(markdown).not.toContain(`\`${CI_STEP}\``);
    expect(markdown).not.toContain(`\`${HEALTHY}\``);
    expect(actionableSuites(filterAnalysis, options)).toHaveLength(3);
  });

  it("includes ci-operator step results with showCiSteps", () => {
    const options = { showCiSteps: true };
    const markdown = generateBulkTriagePrompt(
      filterAnalysis,
      devVersion,
      repo,
      options,
    );

    expect(markdown).toContain(`\`${SUITE}\``);
    expect(markdown).toContain(`\`${CI_STEP}\``);
    expect(markdown).not.toContain(`\`${LOW_SAMPLE}\``);
    expect(actionableSuites(filterAnalysis, options)).toHaveLength(2);
  });

  it("restricts to suites with QE-agent patches with qeFixesOnly", () => {
    const options = { qeFixesOnly: true };
    const markdown = generateBulkTriagePrompt(
      filterAnalysis,
      devVersion,
      repo,
      options,
    );

    expect(markdown).toContain("and a QE-agent fix patch");
    expect(markdown).toContain(
      "restricted to suites with a QE-agent fix patch",
    );
    expect(actionableSuites(filterAnalysis, options)).toHaveLength(1);

    // Combined with showLowSample, still only the patched suite survives.
    expect(
      actionableSuites(filterAnalysis, { ...options, showLowSample: true }),
    ).toHaveLength(1);
  });

  it("combines showLowSample and showCiSteps", () => {
    const options = { showLowSample: true, showCiSteps: true };
    const markdown = generateBulkTriagePrompt(
      filterAnalysis,
      devVersion,
      repo,
      options,
    );

    expect(markdown).toContain(`\`${LOW_SAMPLE}\``);
    expect(markdown).toContain(`\`${CI_STEP}\``);
    expect(actionableSuites(filterAnalysis, options)).toHaveLength(4);
  });
});
