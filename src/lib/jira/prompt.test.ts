import { describe, expect, it } from "vitest";
import { aggregate } from "@/lib/ci/aggregate";
import { REPOSITORIES } from "@/lib/ci/repository";
import type {
  Build,
  BuildId,
  JobRef,
  QeAgentRunArtifacts,
  RunResult,
  SuiteResult,
} from "@/lib/ci/types";
import { generateBulkTriagePrompt } from "./bulkPrompt";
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

const builds: Build[] = [
  {
    id: "2112292663146319872" as BuildId,
    jobName: job.name,
    result: "FAILURE",
    startedIso: "2026-10-19T00:00:00Z",
    startedMs: 1,
    durationMs: 1000,
    prNumber: 17377,
    prTitle: null,
    prAuthor: null,
    baseRef: "main",
    objectPrefix:
      "pr-logs/pull/openshift_console/17377/pull-ci-openshift-console-main-e2e-gcp-console/2112292663146319872/",
    spyglassUrl: "https://prow.ci.openshift.org/view/gs/x",
  },
];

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

const runs: RunResult[] = [
  {
    buildId: builds[0].id,
    startedIso: builds[0].startedIso,
    prowResult: "FAILURE",
    status: "analyzed",
    sourcePaths: ["junit-playwright.xml"],
    suites: [suite],
    qeAgent,
  },
];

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
