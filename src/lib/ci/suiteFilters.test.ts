import { describe, expect, it } from "vitest";
import type { SuiteStat } from "./types";
import { hasQeAgentFix, isCiStepSuite, isLowSampleSuite } from "./suiteFilters";

function stat(overrides: Partial<SuiteStat>): SuiteStat {
  return {
    name: "console/example.spec.ts",
    searchTerm: "console/example.spec.ts",
    origin: "test",
    appearedIn: 3,
    failedIn: 1,
    flakedIn: 0,
    failureRate: 0.34,
    flakeRate: 0,
    unhealthyRate: 0.34,
    impact: 1,
    topCases: [],
    failingBuildIds: [],
    distinctPRs: 2,
    totalPRs: 3,
    cells: {},
    branches: ["main"],
    ...overrides,
  };
}

describe("low-sample suite visibility", () => {
  it("keeps suites with at least 3 runs and 2 unhealthy PRs", () => {
    expect(isLowSampleSuite(stat({}))).toBe(false);
    expect(isLowSampleSuite(stat({ appearedIn: 30, distinctPRs: 20 }))).toBe(
      false,
    );
  });

  it("hides suites with fewer than 3 runs even across 2+ PRs (OR rule)", () => {
    // 2 runs, 2 PRs. The original AND version of this filter kept these
    // visible; they were the reason the condition became an OR.
    expect(isLowSampleSuite(stat({ appearedIn: 2, distinctPRs: 2 }))).toBe(
      true,
    );
  });

  it("hides suites whose unhealthy runs all come from a single PR (OR rule)", () => {
    // 5 runs, 1 PR: enough appearances, but the failure tracks one PR's
    // change. The appearedIn-only version of this filter kept these visible.
    expect(isLowSampleSuite(stat({ appearedIn: 5, distinctPRs: 1 }))).toBe(
      true,
    );
  });

  it("hides healthy suites (no unhealthy PRs at all)", () => {
    expect(isLowSampleSuite(stat({ appearedIn: 10, distinctPRs: 0 }))).toBe(
      true,
    );
  });
});

describe("ci-operator step detection", () => {
  it("flags step graph results, not test suites", () => {
    expect(isCiStepSuite(stat({ origin: "ci-operator" }))).toBe(true);
    expect(isCiStepSuite(stat({ origin: "test" }))).toBe(false);
  });
});

describe("QE-agent fix detection", () => {
  it("requires at least one patch run", () => {
    expect(hasQeAgentFix(stat({}))).toBe(false);
    expect(
      hasQeAgentFix(
        stat({ qeAgent: { analyzedIn: 2, patchRuns: 0, runs: [] } }),
      ),
    ).toBe(false);
    expect(
      hasQeAgentFix(
        stat({ qeAgent: { analyzedIn: 2, patchRuns: 1, runs: [] } }),
      ),
    ).toBe(true);
  });
});
