import { describe, expect, it } from "vitest";
import type { QeAgentSuiteRun } from "@/lib/ci/types";
import {
  groupQePatches,
  QE_PATCH_INLINE_LIMIT,
  qeVerificationText,
  renderQePatchFacts,
} from "./qePrompt";

function qeRun(
  buildId: string,
  opts: Partial<QeAgentSuiteRun> = {},
): QeAgentSuiteRun {
  return {
    buildId,
    startedIso: "2026-10-19T00:59:47Z",
    spyglassUrl: "https://prow.ci.openshift.org/view/gs/x",
    prNumber: 17_377,
    classifications: [],
    hasPatch: true,
    verificationStatus: "unverified",
    verifiedRuns: 0,
    reason: null,
    testedCommit: "9c2fd63734abb3a3a23e4c02ae27fcbf95962e1b",
    manifestPath:
      "pr-logs/x/artifacts/e2e-gcp-console/openshift-console-qe-agent/artifacts/console-flake-result.json",
    analysisPath:
      "pr-logs/x/artifacts/e2e-gcp-console/openshift-console-qe-agent/artifacts/console-flake-analysis.md",
    patchPath:
      "pr-logs/x/artifacts/e2e-gcp-console/openshift-console-qe-agent/artifacts/console-flake-fix.patch",
    evidenceDirPath:
      "pr-logs/x/artifacts/e2e-gcp-console/openshift-console-qe-agent/artifacts/console-flake-evidence/",
    patchContent: `diff-${buildId}`,
    ...opts,
  };
}

describe("QE patch grouping", () => {
  it("deduplicates identical patch content across runs", () => {
    const groups = groupQePatches([
      qeRun("1", { patchContent: "same" }),
      qeRun("2", { patchContent: "same" }),
      qeRun("3", { patchContent: "other" }),
    ]);
    expect(groups).toHaveLength(2);
    expect(groups[0]?.runs.map((r) => r.buildId)).toStrictEqual(["1", "2"]);
    expect(groups[1]?.runs.map((r) => r.buildId)).toStrictEqual(["3"]);
  });

  it("never merges runs whose patch content is unavailable", () => {
    const groups = groupQePatches([
      qeRun("1", { patchContent: null }),
      qeRun("2", { patchContent: null }),
    ]);
    expect(groups).toHaveLength(2);
    expect(groups.every((g) => g.content === null)).toBe(true);
  });
});

describe("QE verification labels", () => {
  it("includes the reason and verified run count", () => {
    expect(qeVerificationText(qeRun("1", { reason: "lint failed" }))).toBe(
      "unverified — reason: lint failed",
    );
    expect(
      qeVerificationText(
        qeRun("1", {
          verificationStatus: "verified",
          reason: null,
          verifiedRuns: 2,
        }),
      ),
    ).toBe("verified — 2 verified runs");
    expect(qeVerificationText(qeRun("1", { verificationStatus: null }))).toBe(
      "unknown",
    );
  });
});

describe("QE patch fact rendering", () => {
  it("inlines the first patches and links the rest", () => {
    const runs = Array.from({ length: QE_PATCH_INLINE_LIMIT + 2 }, (_, i) =>
      qeRun(`21100000000000000${i}0`),
    );
    const md = renderQePatchFacts(runs, "intro line");
    expect(md).toContain("intro line");
    expect(md).toContain("````diff");
    expect(md).toContain("diff-2110000000000000000");
    expect(md).toContain("#### Patch 1 —");
    expect(md).toContain(`#### Patch ${QE_PATCH_INLINE_LIMIT} —`);
    expect(md).toContain(`#### Patch ${QE_PATCH_INLINE_LIMIT + 1} —`);
    expect(md).toContain(`#### Patch ${QE_PATCH_INLINE_LIMIT + 2} —`);
    // Patches beyond the inline limit are linked, not embedded
    expect(md).toContain("Not inlined");
    expect(md).toContain(
      "https://gcs.ci.openshift.org/gcs/test-platform-results-public/pr-logs/x/artifacts/e2e-gcp-console/openshift-console-qe-agent/artifacts/console-flake-fix.patch",
    );
    // Run table lists every run
    for (const r of runs) {
      expect(md).toContain(`\`${r.buildId}\``);
    }
  });

  it("notes when patch content is unavailable", () => {
    const md = renderQePatchFacts(
      [qeRun("1", { patchContent: null })],
      "intro",
    );
    expect(md).toContain("Patch content unavailable");
  });

  it("spends the inline budget only on patches that downloaded", () => {
    // The three newest patches failed to download; the fourth is a real diff
    // and must still be inlined rather than pushed out to a link.
    const runs = [
      qeRun("2110000000000000001", { patchContent: null }),
      qeRun("2110000000000000002", { patchContent: null }),
      qeRun("2110000000000000003", { patchContent: null }),
      qeRun("2110000000000000004", { patchContent: "real diff" }),
    ];
    const md = renderQePatchFacts(runs, "intro");
    expect(md).toContain("````diff\nreal diff\n````");
    expect(md).not.toContain("Not inlined");
    expect(md.match(/Patch content unavailable/g)).toHaveLength(3);
  });

  it("collapses runs that share a patch and lists their commits", () => {
    const md = renderQePatchFacts(
      [
        qeRun("1", {
          patchContent: "same",
          prNumber: null,
          verificationStatus: "verified",
          verifiedRuns: 1,
        }),
        qeRun("2", { patchContent: "same", testedCommit: "deadbeef" }),
      ],
      "intro",
    );
    expect(md).toContain("#### Patch 1 — seen in 2 runs");
    expect(md).toContain("verified — 1 verified run");
    expect(md).toContain("| `1` | 2026-10-19 | — |");
    expect(md).toContain(
      "- Tested commits: `9c2fd63734abb3a3a23e4c02ae27fcbf95962e1b`, `deadbeef`",
    );
  });

  it("omits the commit line when no run recorded one", () => {
    const md = renderQePatchFacts(
      [qeRun("1", { testedCommit: null })],
      "intro",
    );
    expect(md).toContain("#### Patch 1 — seen in 1 run ");
    expect(md).not.toContain("Tested commit");
  });

  it("says so when the patch file itself is missing from the run", () => {
    const withoutPath = { patchPath: null };
    const unavailable = renderQePatchFacts(
      [qeRun("1", { ...withoutPath, patchContent: null })],
      "intro",
    );
    expect(unavailable).toContain(
      "Patch content unavailable — download: (patch file not found in this run's artifacts)",
    );

    const overLimit = renderQePatchFacts(
      Array.from({ length: QE_PATCH_INLINE_LIMIT + 1 }, (_, i) =>
        qeRun(`2110000000000000${i}0`, withoutPath),
      ),
      "intro",
    );
    expect(overLimit).toContain(
      `Not inlined (inline limit of ${QE_PATCH_INLINE_LIMIT} reached) — download: (patch file not found in this run's artifacts)`,
    );
  });
});
