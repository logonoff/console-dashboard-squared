import { describe, expect, it } from "vitest";
import { aggregate } from "./aggregate";
import { REPOSITORIES } from "./repository";
import type {
  Build,
  BuildId,
  JobRef,
  QeAgentRunArtifacts,
  RunResult,
  SuiteResult,
} from "./types";

const repo = REPOSITORIES["openshift/console"];
const job: JobRef = {
  branch: "main",
  suffix: "e2e-gcp-console",
  name: "pull-ci-openshift-console-main-e2e-gcp-console",
  lastRunIso: null,
};

const SUITE_A = "dev-console/cluster-customization.spec.ts";
const SUITE_B = "console/crud/other-routes.spec.ts";
const SUITE_C = "smoke/smoke-test.spec.ts";

function build(
  id: string,
  startedIso: string,
  prNumber: number,
  index: number,
): Build {
  return {
    id: id as BuildId,
    jobName: job.name,
    result: "FAILURE",
    startedIso,
    startedMs: index,
    durationMs: 1000,
    prNumber,
    prTitle: null,
    prAuthor: null,
    baseRef: "main",
    objectPrefix: `pr-logs/pull/openshift_console/${prNumber}/${job.name}/${id}/`,
    spyglassUrl: `https://prow.ci.openshift.org/view/gs/test-platform-results-public/pr-logs/pull/openshift_console/${prNumber}/${job.name}/${id}`,
  };
}

function suite(
  name: string,
  outcome: "pass" | "fail",
  flaked: boolean,
): SuiteResult {
  return {
    name,
    file: null,
    origin: "test",
    cases: [
      {
        name: `${name} case`,
        classname: null,
        outcome,
        attempts: flaked ? 2 : 1,
        flaked,
        failureType: outcome === "fail" ? "AssertionError" : null,
        failureMessage: outcome === "fail" ? "boom" : null,
        timeSec: 1,
      },
    ],
    counts: {
      total: 1,
      passed: outcome === "pass" ? 1 : 0,
      failed: outcome === "fail" ? 1 : 0,
      skipped: 0,
      flaked: flaked ? 1 : 0,
    },
    ran: true,
  };
}

function qeArtifacts(opts: {
  classificationSpecs: { spec: string; classification: string }[];
  targetSpecs: string[];
  withPatch: boolean;
}): QeAgentRunArtifacts {
  const dir =
    "pr-logs/pull/openshift_console/17377/pull-ci-openshift-console-main-e2e-gcp-console/2112292663146319872/artifacts/e2e-gcp-console/openshift-console-qe-agent/artifacts";
  return {
    manifestPath: `${dir}/console-flake-result.json`,
    analysisPath: `${dir}/console-flake-analysis.md`,
    patchPath: opts.withPatch ? `${dir}/console-flake-fix.patch` : null,
    evidenceDirPath: `${dir}/console-flake-evidence/`,
    classification: opts.classificationSpecs.map((c) => ({
      classification: c.classification,
      name: `${c.spec} case`,
      observedFlaky: true,
      project: "console",
      spec: c.spec,
    })),
    targets: opts.targetSpecs.map((spec) => ({
      name: `${spec} case`,
      project: "console",
      spec,
    })),
    patchFile: opts.withPatch ? "console-flake-fix.patch" : null,
    verificationStatus: opts.withPatch ? "unverified" : null,
    verifiedRuns: opts.withPatch ? 0 : null,
    reason: opts.withPatch ? "lint failed" : null,
    testedCommit: "9c2fd63734abb3a3a23e4c02ae27fcbf95962e1b",
    historyStatus: "unavailable",
    schemaVersion: 1,
    jobName: job.name,
    patchContent: opts.withPatch ? "diff --git a/x b/x" : null,
    analysisMd: "# analysis",
  };
}

function run(
  buildId: string,
  suites: SuiteResult[],
  qeAgent?: QeAgentRunArtifacts,
): RunResult {
  return {
    buildId: buildId as BuildId,
    startedIso: "",
    prowResult: "FAILURE",
    status: "analyzed",
    sourcePaths: ["junit-playwright.xml"],
    suites,
    ...(qeAgent ? { qeAgent } : {}),
  };
}

describe("aggregate QE-agent join", () => {
  it("narrows run qeAgent artifacts onto suites", () => {
    const b1 = build("2112292663146319872", "2026-10-19T00:00:00Z", 17377, 1);
    const b2 = build("2111111111111111111", "2026-10-12T00:00:00Z", 17301, 0);

    const runs: RunResult[] = [
      run(
        b1.id,
        [suite(SUITE_A, "fail", false), suite(SUITE_B, "pass", true)],
        qeArtifacts({
          classificationSpecs: [
            { spec: SUITE_A, classification: "test_defect" },
            { spec: SUITE_B, classification: "product_defect" },
          ],
          targetSpecs: [SUITE_A],
          withPatch: true,
        }),
      ),
      run(
        b2.id,
        [suite(SUITE_A, "pass", true), suite(SUITE_C, "pass", false)],
        qeArtifacts({
          classificationSpecs: [
            { spec: SUITE_A, classification: "product_defect" },
          ],
          targetSpecs: [],
          withPatch: false,
        }),
      ),
    ];

    const analysis = aggregate(job, [b1, b2], runs, 14, repo);
    const byName = new Map(analysis.suites.map((s) => [s.name, s]));

    const a = byName.get(SUITE_A);
    expect(a?.qeAgent).toBeDefined();
    expect(a?.qeAgent?.analyzedIn).toBe(2);
    expect(a?.qeAgent?.patchRuns).toBe(1);
    expect(a?.qeAgent?.runs).toHaveLength(2);
    // Newest first
    expect(a?.qeAgent?.runs[0].buildId).toBe(b1.id);
    expect(a?.qeAgent?.runs[0].hasPatch).toBe(true);
    expect(a?.qeAgent?.runs[0].patchContent).toBe("diff --git a/x b/x");
    expect(a?.qeAgent?.runs[0].verificationStatus).toBe("unverified");
    expect(a?.qeAgent?.runs[1].buildId).toBe(b2.id);
    expect(a?.qeAgent?.runs[1].hasPatch).toBe(false);
    expect(a?.qeAgent?.runs[1].patchContent).toBeNull();
    // Classification narrowed to this suite only
    expect(a?.qeAgent?.runs[0].classifications).toHaveLength(1);
    expect(a?.qeAgent?.runs[0].classifications[0]?.spec).toBe(SUITE_A);

    // Analyzed without a fix — badge tier 1
    const b = byName.get(SUITE_B);
    expect(b?.qeAgent?.analyzedIn).toBe(1);
    expect(b?.qeAgent?.patchRuns).toBe(0);
    expect(b?.qeAgent?.runs[0].hasPatch).toBe(false);

    // Never mentioned by the QE agent — no qeAgent field at all
    expect(byName.get(SUITE_C)?.qeAgent).toBeUndefined();
  });

  it("marks hasPatch false when the patch is targeted but missing", () => {
    const b1 = build("2112292663146319872", "2026-10-19T00:00:00Z", 17377, 1);
    const artifacts = qeArtifacts({
      classificationSpecs: [{ spec: SUITE_A, classification: "test_defect" }],
      targetSpecs: [SUITE_A],
      withPatch: true,
    });
    const missing = { ...artifacts, patchPath: null };
    const runs = [run(b1.id, [suite(SUITE_A, "fail", false)], missing)];
    const analysis = aggregate(job, [b1], runs, 14, repo);
    const a = analysis.suites.find((s) => s.name === SUITE_A);
    expect(a?.qeAgent?.patchRuns).toBe(0);
    expect(a?.qeAgent?.runs[0].hasPatch).toBe(false);
  });
});
