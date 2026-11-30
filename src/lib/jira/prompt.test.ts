import { describe, expect, it } from "vitest";
import { aggregate } from "@/lib/ci/aggregate";
import { AGGREGATE_BRANCH } from "@/lib/ci/constants";
import type { Repository } from "@/lib/ci/repository";
import { REPOSITORIES } from "@/lib/ci/repository";
import type {
  Build,
  CaseResult,
  JobRef,
  QeAgentRunArtifacts,
  RunResult,
  SuiteOrigin,
  SuiteResult,
} from "@/lib/ci/types";
import {
  analysis as analysisFixture,
  suiteStat as suiteStatFixture,
} from "@/testing/fixtures";
import { actionableSuites, generateBulkTriagePrompt } from "./bulkPrompt";
import { generateBugPrompt } from "./prompt";
import { defined } from "@/testing/defined";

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
const PR_NUMBERS = [17_377, 17_377, 17_378];

const builds: Build[] = PR_NUMBERS.map((prNumber, i) => ({
  id: `211229266314631987${i}`,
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
      suite: defined(suiteStat, `suite ${SUITE}`),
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

// ---------------------------------------------------------------------------
// Aggregate mode — branch → JIRA version mapping table
// ---------------------------------------------------------------------------

describe("generateBulkTriagePrompt branch-to-version table in aggregate mode", () => {
  const MULTI_BRANCH = "dev-console/multi-branch.spec.ts";

  // One failing suite across four builds on three branches, all distinct PRs:
  // enough signal to stay actionable, and branches derived per build jobName.
  const branchCases = [
    { branch: "main", pr: 17_377, id: "2112292663146319900" },
    { branch: "main", pr: 17_378, id: "2112292663146319901" },
    { branch: "release-5.0", pr: 17_379, id: "2112292663146319902" },
    { branch: "release-4.19", pr: 17_380, id: "2112292663146319903" },
  ];

  const aggBuilds: Build[] = branchCases.map(({ branch, pr, id }) => ({
    id,
    jobName: `pull-ci-openshift-console-${branch}-e2e-gcp-console`,
    result: "FAILURE",
    startedIso: "2026-10-19T01:00:00Z",
    startedMs: Number(id.slice(-4)),
    durationMs: 1000,
    prNumber: pr,
    prTitle: null,
    prAuthor: null,
    baseRef: branch,
    objectPrefix: `pr-logs/pull/openshift_console/${pr}/pull-ci-openshift-console-${branch}-e2e-gcp-console/${id}/`,
    spyglassUrl: "https://prow.ci.openshift.org/view/gs/x",
  }));

  const aggRuns: RunResult[] = aggBuilds.map((build) => ({
    buildId: build.id,
    startedIso: build.startedIso,
    prowResult: "FAILURE",
    status: "analyzed",
    sourcePaths: ["junit-playwright.xml"],
    suites: [suiteOf(MULTI_BRANCH, "test", [caseOf("MB-01", "fail")])],
  }));

  const aggJob: JobRef = {
    branch: AGGREGATE_BRANCH,
    suffix: "e2e-gcp-console",
    name: "pull-ci-openshift-console-.*-e2e-gcp-console",
    lastRunIso: null,
  };

  const aggAnalysis = aggregate(aggJob, aggBuilds, aggRuns, 14, repo);

  it("renders one version mapping row per branch with the short form stripped of the z suffix", () => {
    const markdown = generateBulkTriagePrompt(aggAnalysis, devVersion, repo);

    expect(markdown).toContain("Branch → JIRA version mapping");
    // main is at the dev version → trunk form
    expect(markdown).toContain("| `main` | main | `5.1.0` | `5.1` | `5.1.z` |");
    // branches below the dev version → z-stream, short form drops .z
    expect(markdown).toContain(
      "| `release-5.0` | 5.0 | `5.0.z` | `5.0` | `5.0.z` |",
    );
    expect(markdown).toContain(
      "| `release-4.19` | 4.19 | `4.19.z` | `4.19` | `4.19.z` |",
    );
    // the bug this pins: the z column appended ".z" to an unstripped short
    // form, producing "5.0.z.z"
    expect(markdown).not.toContain(".z.z");
    expect(markdown).not.toContain("5.0.z.z");
  });
});

// ---------------------------------------------------------------------------
// Single-suite prompt without QE-agent artifacts
// ---------------------------------------------------------------------------

describe("generateBugPrompt for a suite with no QE-agent artifacts", () => {
  const { markdown } = generateBugPrompt({
    analysis: analysisFixture({
      counts: {
        total: 10,
        analyzed: 7,
        noArtifact: 1,
        excluded: 1,
        errored: 1,
      },
    }),
    suite: suiteStatFixture({
      name: "console/crud/`weird`|name.spec.ts",
      searchTerm: "console/crud/weird.spec.ts",
    }),
    devVersion,
    repo,
    nowIso: "2026-11-24T12:00:00.000Z",
  });

  it("escapes backticks and pipes inside the suite's table cell", () => {
    expect(markdown).toContain(
      "| Test suite | `console/crud/'weird'\\|name.spec.ts` |",
    );
  });

  it("adds errored builds to the excluded total", () => {
    expect(markdown).toContain(
      "| Builds excluded (pending/aborted/error/no artifact) | 3 |",
    );
  });

  it("notes the absence of failing cases and sample runs", () => {
    expect(markdown).toContain(
      "_No hard failures recorded (all were flakes)._",
    );
    expect(markdown).toContain("_No failing run samples available._");
  });

  it("omits the QE-agent sections and keeps the step numbering at four", () => {
    expect(markdown).not.toContain("QE-agent");
    expect(markdown).not.toContain("| Fix PR |");
    expect(markdown).toContain("## Step 4 — final report");
  });
});

describe("generateBugPrompt version, summary, and sample-run handling", () => {
  it("honours an explicit version override", () => {
    const { markdown } = generateBugPrompt({
      analysis: analysisFixture(),
      suite: suiteStatFixture(),
      devVersion,
      repo,
      versionOverride: "4.19.z",
    });
    expect(markdown).toContain(
      'affectedVersion in ("4.19.z", "4.19", "4.19.z")',
    );
    expect(markdown).toContain('"name": "4.19.z"');
  });

  it("shortens an over-long summary to the suite basename", () => {
    const stem = "a".repeat(140);
    const { markdown } = generateBugPrompt({
      analysis: analysisFixture(),
      suite: suiteStatFixture({ name: `console/crud/${stem}.spec.ts` }),
      devVersion,
      repo,
    });
    expect(markdown).toContain(
      `[ci-watcher]: main - ${stem}.spec.ts has 30% failure rate`,
    );
  });

  it("tolerates a failing build that is no longer in the window", () => {
    const { markdown } = generateBugPrompt({
      analysis: analysisFixture(),
      suite: suiteStatFixture({ failingBuildIds: ["2111111111111111111"] }),
      devVersion,
      repo,
    });
    expect(markdown).toContain("- `2111111111111111111` —  — PR #? — ");
  });

  it("falls back to the repo's own component name", () => {
    const { markdown } = generateBugPrompt({
      analysis: analysisFixture(),
      suite: suiteStatFixture(),
      devVersion,
      // A component with no entry in JIRA.components
      repo: { ...repo, component: "installer" } as unknown as Repository,
    });
    expect(markdown).toContain('component = "installer"');
    expect(markdown).toContain(
      '"components": [\n    {\n      "name": "installer"',
    );
  });
});
