import { describe, expect, it } from "vitest";
import { aggregate } from "./aggregate";
import { REPOSITORIES } from "./repository";
import type {
  Build,
  CaseResult,
  JobRef,
  QeAgentRunArtifacts,
  RunResult,
  RunStatus,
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
    id,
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
    buildId,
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
    const b1 = build("2112292663146319872", "2026-10-19T00:00:00Z", 17_377, 1);
    const b2 = build("2111111111111111111", "2026-10-12T00:00:00Z", 17_301, 0);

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
    const b1 = build("2112292663146319872", "2026-10-19T00:00:00Z", 17_377, 1);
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

// ---------------------------------------------------------------------------
// Ordering
// ---------------------------------------------------------------------------

function failCase(name: string, classname: string | null): CaseResult {
  return {
    name,
    classname,
    outcome: "fail",
    attempts: 1,
    flaked: false,
    failureType: "AssertionError",
    failureMessage: null,
    timeSec: 1,
  };
}

function suiteOf(name: string, cases: CaseResult[]): SuiteResult {
  return {
    name,
    file: null,
    origin: "test",
    cases,
    counts: {
      total: cases.length,
      passed: cases.filter((c) => c.outcome === "pass").length,
      failed: cases.filter((c) => c.outcome === "fail").length,
      skipped: cases.filter((c) => c.outcome === "skip").length,
      flaked: cases.filter((c) => c.flaked).length,
    },
    ran: cases.some((c) => c.outcome !== "skip"),
  };
}

function failingSuite(name: string): SuiteResult {
  return suiteOf(name, [failCase("a", null)]);
}

const qeForSuiteA = () =>
  qeArtifacts({
    classificationSpecs: [{ spec: SUITE_A, classification: "test_defect" }],
    targetSpecs: [SUITE_A],
    withPatch: true,
  });

describe("newest-first ordering of aggregated builds", () => {
  it("sorts scrambled builds and every ordered field newest-first", () => {
    // Aggregate mode concatenates one newest-first array per branch, so the
    // combined input arrives out of time order.
    const oldest = build("2111111111111111111", "2026-10-10T00:00:00Z", 1, 1);
    const middle = build("2111111111111111112", "2026-10-12T00:00:00Z", 2, 2);
    const newest = build("2111111111111111113", "2026-10-14T00:00:00Z", 3, 3);
    const scrambled = [middle, oldest, newest];
    const runs = scrambled.map((b) =>
      run(b.id, [failingSuite(SUITE_A)], qeForSuiteA()),
    );

    const analysis = aggregate(job, scrambled, runs, 14, repo);
    const newestFirst = [newest.id, middle.id, oldest.id];

    expect(analysis.builds.map((b) => b.id)).toStrictEqual(newestFirst);
    const a = analysis.suites.find((s) => s.name === SUITE_A);
    expect(a?.failingBuildIds).toStrictEqual(newestFirst);
    expect(a?.qeAgent?.runs.map((r) => r.buildId)).toStrictEqual(newestFirst);
  });

  it("samples at most five failing builds, newest first", () => {
    const builds = Array.from({ length: 6 }, (_, i) =>
      build(`211111111111111111${i}`, "2026-10-10T00:00:00Z", 17_300 + i, i),
    );
    const runs = builds.map((b) => run(b.id, [failingSuite(SUITE_A)]));
    const analysis = aggregate(job, builds, runs, 14, repo);
    const a = analysis.suites.find((s) => s.name === SUITE_A);
    expect(a?.failedIn).toBe(6);
    expect(a?.failingBuildIds).toStrictEqual(
      builds
        .map((b) => b.id)
        .toReversed()
        .slice(0, 5),
    );
  });
});

// ---------------------------------------------------------------------------
// Top failing cases
// ---------------------------------------------------------------------------

describe("per-suite top failing cases", () => {
  it("counts runs rather than case occurrences for a shared case name", () => {
    // Two cases with one name but different classnames fail in a single run.
    // Keying on the name alone reported "failed in 2/1 runs".
    const b1 = build("2112292663146319872", "2026-10-19T00:00:00Z", 17_377, 1);
    const shared = suiteOf(SUITE_A, [
      failCase("shared title", "suites/a.spec.ts"),
      failCase("shared title", "suites/b.spec.ts"),
    ]);
    const analysis = aggregate(job, [b1], [run(b1.id, [shared])], 14, repo);
    const a = analysis.suites.find((s) => s.name === SUITE_A);
    expect(a?.appearedIn).toBe(1);
    expect(a?.topCases).toHaveLength(2);
    expect(a?.topCases.map((t) => t.failedIn)).toStrictEqual([1, 1]);
  });

  it("ranks a case's failure messages by frequency", () => {
    const messages = ["timed out", "timed out", "not visible"];
    const builds = messages.map((_, i) =>
      build(`211229266314631987${i}`, "2026-10-19T00:00:00Z", 17_370 + i, i),
    );
    const runs = builds.map((b, i) =>
      run(b.id, [
        suiteOf(SUITE_A, [
          { ...failCase("case", null), failureMessage: messages[i] },
        ]),
      ]),
    );
    const analysis = aggregate(job, builds, runs, 14, repo);
    const a = analysis.suites.find((s) => s.name === SUITE_A);
    expect(a?.topCases[0].failedIn).toBe(3);
    expect(a?.topCases[0].messages).toStrictEqual([
      { message: "timed out", type: null, count: 2 },
      { message: "not visible", type: null, count: 1 },
    ]);
  });

  it("skips passing cases and failures that carry no message", () => {
    const b1 = build("2112292663146319872", "2026-10-19T00:00:00Z", 17_377, 1);
    const mixed = suiteOf(SUITE_A, [
      failCase("broken", null),
      { ...failCase("fine", null), outcome: "pass", failureType: null },
    ]);
    const analysis = aggregate(job, [b1], [run(b1.id, [mixed])], 14, repo);
    const a = analysis.suites.find((s) => s.name === SUITE_A);
    expect(a?.topCases).toHaveLength(1);
    expect(a?.topCases[0].name).toBe("broken");
    expect(a?.topCases[0].messages).toStrictEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Denominators, statuses, and cells
// ---------------------------------------------------------------------------

function statusRun(buildId: string, status: RunStatus): RunResult {
  return {
    buildId,
    startedIso: "",
    prowResult: "FAILURE",
    status,
    sourcePaths: [],
    suites: [],
  };
}

describe("denominators and run-status accounting", () => {
  it("counts each run status and marks its cell nodata", () => {
    const analyzed = build("2111111111111111114", "2026-10-14T00:00:00Z", 1, 4);
    const noArtifact = build(
      "2111111111111111113",
      "2026-10-13T00:00:00Z",
      2,
      3,
    );
    const excluded = build("2111111111111111112", "2026-10-12T00:00:00Z", 3, 2);
    const errored = build("2111111111111111111", "2026-10-11T00:00:00Z", 4, 1);
    const unknown = build("2111111111111111110", "2026-10-10T00:00:00Z", 5, 0);

    const analysis = aggregate(
      job,
      [analyzed, noArtifact, excluded, errored, unknown],
      [
        run(analyzed.id, [failingSuite(SUITE_A)]),
        statusRun(noArtifact.id, "no-artifact"),
        statusRun(excluded.id, "excluded"),
        statusRun(errored.id, "error"),
      ],
      14,
      repo,
    );

    expect(analysis.counts).toStrictEqual({
      total: 4,
      analyzed: 1,
      noArtifact: 1,
      excluded: 1,
      errored: 1,
    });
    const a = analysis.suites.find((s) => s.name === SUITE_A);
    expect(a?.appearedIn).toBe(1);
    expect(a?.cells).toStrictEqual({
      [analyzed.id]: "fail",
      [noArtifact.id]: "nodata",
      [excluded.id]: "nodata",
      [errored.id]: "nodata",
      // No run at all for this build
      [unknown.id]: "nodata",
    });
  });

  it("marks a suite absent from an analyzed run and a fully skipped one", () => {
    const b1 = build("2111111111111111112", "2026-10-12T00:00:00Z", 1, 2);
    const b2 = build("2111111111111111111", "2026-10-11T00:00:00Z", 2, 1);
    const skipped = suiteOf(SUITE_A, [
      { ...failCase("a", null), outcome: "skip", failureType: null },
    ]);
    const analysis = aggregate(
      job,
      [b1, b2],
      [
        run(b1.id, [failingSuite(SUITE_A), skipped]),
        run(b2.id, [failingSuite(SUITE_B)]),
      ],
      14,
      repo,
    );
    const a = analysis.suites.find((s) => s.name === SUITE_A);
    expect(a?.cells[b2.id]).toBe("absent");
    expect(a?.appearedIn).toBe(1);
  });

  it("drops a suite that never ran in any analyzed build", () => {
    const b1 = build("2111111111111111111", "2026-10-11T00:00:00Z", 1, 1);
    const onlySkipped = suiteOf(SUITE_C, [
      { ...failCase("a", null), outcome: "skip", failureType: null },
    ]);
    const analysis = aggregate(
      job,
      [b1],
      [run(b1.id, [onlySkipped])],
      14,
      repo,
    );
    expect(analysis.suites).toStrictEqual([]);
  });

  it("takes the dptools search term from the suite's file attribute", () => {
    const b1 = build("2111111111111111111", "2026-10-11T00:00:00Z", 1, 1);
    const withFile: SuiteResult = {
      ...failingSuite("Helm release"),
      file: "features/helm-release.feature",
    };
    const analysis = aggregate(job, [b1], [run(b1.id, [withFile])], 14, repo);
    expect(analysis.suites[0].searchTerm).toBe("features/helm-release.feature");
  });

  it("tolerates builds that carry no pull request number", () => {
    const failing = {
      ...build("2111111111111111112", "2026-10-12T00:00:00Z", 1, 2),
      prNumber: null,
    };
    const flaking = {
      ...build("2111111111111111111", "2026-10-11T00:00:00Z", 2, 1),
      prNumber: null,
    };
    const analysis = aggregate(
      job,
      [failing, flaking],
      [
        run(failing.id, [failingSuite(SUITE_A)]),
        run(flaking.id, [suite(SUITE_A, "pass", true)]),
      ],
      14,
      repo,
    );
    const a = analysis.suites.find((s) => s.name === SUITE_A);
    expect(a?.failedIn).toBe(1);
    expect(a?.flakedIn).toBe(1);
    expect(a?.distinctPRs).toBe(0);
    expect(a?.totalPRs).toBe(0);
  });

  it("defaults the origin of a cached suite that predates the field", () => {
    const b1 = build("2111111111111111111", "2026-10-11T00:00:00Z", 1, 1);
    const legacy = {
      ...failingSuite(SUITE_A),
      origin: undefined,
    } as unknown as SuiteResult;
    const analysis = aggregate(job, [b1], [run(b1.id, [legacy])], 14, repo);
    expect(analysis.suites[0].origin).toBe("test");
  });
});
