import { describe, expect, it } from "vitest";
import { AGGREGATE_BRANCH } from "@/lib/ci/constants";
import type { Repository } from "@/lib/ci/repository";
import type { DevVersionResult } from "@/lib/ci/types";
import { analysis, consoleRepo, jobRef, suiteStat } from "@/testing/fixtures";
import { generateBulkTriagePrompt } from "./bulkPrompt";

const devVersion: DevVersionResult = {
  version: "5.1",
  jiraVersion: "5.1.0",
  sourceBranch: "release-5.1",
  resolvedVia: "sha",
};
const unresolved: DevVersionResult = {
  ...devVersion,
  resolvedVia: "unavailable",
};

const aggregateJob = jobRef({
  branch: AGGREGATE_BRANCH,
  name: "pull-ci-openshift-console-.*-e2e-gcp-console",
});

/** Branch rows of the aggregate "Branch → JIRA version mapping" table. */
function mappedBranches(markdown: string): string[] {
  return [...markdown.matchAll(/^\| `(?<branch>[^`]+)` \| /gm)].map(
    (m) => m.groups?.branch ?? "",
  );
}

describe("bulk triage prompt with an unresolved dev version", () => {
  it("emits no literal null in the JQL or the create fields", () => {
    const markdown = generateBulkTriagePrompt(
      analysis(),
      unresolved,
      consoleRepo,
    );
    expect(markdown).not.toContain("null");
    expect(markdown).toContain('affectedVersion in ("⚠️", "⚠️", "⚠️")');
    expect(markdown).toContain(
      '"versions": [\n    {\n      "name": "⚠️ SET MANUALLY"',
    );
    expect(markdown).toContain(
      '"customfield_10855": [\n    {\n      "name": "⚠️ SET MANUALLY"',
    );
    expect(markdown).toContain("⚠️ DETERMINE PER BRANCH");
  });

  it("marks the in-development version unknown in aggregate mode", () => {
    const markdown = generateBulkTriagePrompt(
      analysis({ job: aggregateJob, suites: [suiteStat()] }),
      unresolved,
      consoleRepo,
    );
    expect(markdown).toContain("Current in-development version: `⚠️ unknown`");
    expect(markdown).toContain(
      "| `main` | main | `⚠️ resolve manually` | `⚠️` | `⚠️` |",
    );
  });
});

describe("branch ordering in the aggregate version mapping", () => {
  it("orders branches by integer tuple, not lexicographically", () => {
    const markdown = generateBulkTriagePrompt(
      analysis({
        job: aggregateJob,
        suites: [
          suiteStat({
            name: "console/a.spec.ts",
            branches: ["release-4.9", "release-4.20", "release-5.0"],
          }),
          suiteStat({
            name: "console/b.spec.ts",
            // release-5.0 repeats: the second visit must not add a row
            branches: ["release-4.19", "main", "release-5.0"],
          }),
        ],
      }),
      devVersion,
      consoleRepo,
    );

    expect(mappedBranches(markdown)).toStrictEqual([
      "main",
      "release-5.0",
      "release-4.20",
      "release-4.19",
      "release-4.9",
    ]);
    expect(markdown.indexOf("| `release-4.20` |")).toBeLessThan(
      markdown.indexOf("| `release-4.9` |"),
    );
    expect(markdown).toContain(
      "| `release-4.20` | 4.20 | `4.20.z` | `4.20` | `4.20.z` |",
    );
  });

  it("sorts branch names that are not release branches last", () => {
    const markdown = generateBulkTriagePrompt(
      analysis({
        job: aggregateJob,
        suites: [
          suiteStat({
            branches: ["sandbox-a", "sandbox-b", "release-5.0", "main"],
          }),
        ],
      }),
      devVersion,
      consoleRepo,
    );
    expect(mappedBranches(markdown)).toStrictEqual([
      "main",
      "release-5.0",
      "sandbox-b",
      "sandbox-a",
    ]);
    // A branch with no JIRA version keeps the placeholder in all three columns
    expect(markdown).toContain(
      "| `sandbox-b` | sandbox-b | `⚠️ resolve manually` | `⚠️` | `⚠️` |",
    );
  });
});

describe("bulk triage prompt edge cases", () => {
  it("falls back to the repo's own component name", () => {
    // A component with no entry in JIRA.components
    const repo = {
      ...consoleRepo,
      component: "installer",
    } as unknown as Repository;
    const markdown = generateBulkTriagePrompt(analysis(), devVersion, repo);
    expect(markdown).toContain('component = "installer"');
    expect(markdown).toContain(
      '"components": [\n    {\n      "name": "installer"',
    );
  });

  it("says so when no suite meets the unhealthy threshold", () => {
    const markdown = generateBulkTriagePrompt(
      analysis({ suites: [suiteStat({ failedIn: 0, flakedIn: 0 })] }),
      devVersion,
      consoleRepo,
    );
    expect(markdown).toContain("_(no suites meet the threshold)_");
    expect(markdown).toContain("**0** of 1 total");
    expect(markdown).not.toContain("## QE-agent fix artifacts");
  });
});
