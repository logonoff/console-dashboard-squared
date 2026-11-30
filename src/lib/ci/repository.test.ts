import { describe, expect, it } from "vitest";
import {
  aggregateJobPattern,
  branchFromJobName,
  branchJobRE,
  catalogPrefix,
  gcsOrgRepo,
  jobNameRE,
  jobPrefix,
  objectPrefixRE,
  parseRepoParam,
  prUrl,
  repoOwner,
  REPOSITORIES,
  repoSlug,
} from "./repository";

const consoleRepo = REPOSITORIES["openshift/console"];
const operator = REPOSITORIES["openshift/console-operator"];

describe("repository lookup", () => {
  it("resolves a known slug", () => {
    expect(parseRepoParam("openshift/console")).toBe(consoleRepo);
    expect(parseRepoParam("openshift/console-operator")).toBe(operator);
  });

  it("returns null for an unknown slug", () => {
    expect(parseRepoParam("openshift/installer")).toBeNull();
  });

  it("returns null for a missing or empty slug", () => {
    expect(parseRepoParam(null)).toBeNull();
    expect(parseRepoParam("")).toBeNull();
  });

  it("returns null for an inherited Object.prototype member", () => {
    // A bare index would resolve these to prototype members, and every caller
    // treats a non-null result as a known repo.
    for (const slug of [
      "constructor",
      "__proto__",
      "toString",
      "hasOwnProperty",
      "valueOf",
    ]) {
      expect(parseRepoParam(slug)).toBeNull();
    }
  });
});

describe("repository-derived strings", () => {
  it("splits the slug into owner and repo", () => {
    expect(repoOwner(consoleRepo)).toBe("openshift");
    expect(repoSlug(consoleRepo)).toBe("console");
    expect(repoSlug(operator)).toBe("console-operator");
  });

  it("builds the prow job prefix and GCS org_repo", () => {
    expect(jobPrefix(consoleRepo)).toBe("pull-ci-openshift-console-");
    expect(gcsOrgRepo(consoleRepo)).toBe("openshift_console");
    expect(catalogPrefix(consoleRepo)).toBe(
      "pr-logs/directory/pull-ci-openshift-console-",
    );
  });

  it("builds the GitHub PR URL", () => {
    expect(prUrl(consoleRepo, 17_149)).toBe(
      "https://github.com/openshift/console/pull/17149",
    );
  });

  it("builds the aggregate dptools job pattern", () => {
    expect(aggregateJobPattern(consoleRepo, "e2e-gcp-console")).toBe(
      "pull-ci-openshift-console-.*-e2e-gcp-console",
    );
  });
});

describe("job name validation regex", () => {
  it("accepts well-formed job names for the repo", () => {
    const re = jobNameRE(consoleRepo);
    expect(re.test("pull-ci-openshift-console-main-e2e-gcp-console")).toBe(
      true,
    );
    expect(re.test("pull-ci-openshift-console-release-5.1-e2e-cypress")).toBe(
      true,
    );
  });

  it("rejects a job name belonging to another repo", () => {
    expect(
      jobNameRE(consoleRepo).test(
        "pull-ci-openshift-console-operator-main-e2e-gcp",
      ),
    ).toBe(true);
    expect(
      jobNameRE(operator).test(
        "pull-ci-openshift-console-main-e2e-gcp-console",
      ),
    ).toBe(false);
  });

  it("rejects path traversal and absolute URLs", () => {
    const re = jobNameRE(consoleRepo);
    expect(re.test("pull-ci-openshift-console-main-../../etc/passwd")).toBe(
      false,
    );
    expect(re.test("https://evil.example.com/x")).toBe(false);
    expect(re.test("pull-ci-openshift-console-main-e2e gcp")).toBe(false);
  });

  it("is anchored so a prefix or a suffix cannot smuggle extra path", () => {
    const re = jobNameRE(consoleRepo);
    expect(re.test("x-pull-ci-openshift-console-main-e2e-gcp-console")).toBe(
      false,
    );
    expect(re.test("pull-ci-openshift-console-main-e2e-gcp-console/..")).toBe(
      false,
    );
    expect(re.test("pull-ci-openshift-console-main-e2e-gcp-console\n")).toBe(
      false,
    );
  });
});

describe("object prefix validation regex", () => {
  it("accepts a canonical run prefix with a trailing slash", () => {
    expect(
      objectPrefixRE(consoleRepo).test(
        "pr-logs/pull/openshift_console/17149/pull-ci-openshift-console-release-5.0-e2e-gcp-console/2097545731324776448/",
      ),
    ).toBe(true);
  });

  it("rejects a prefix without a trailing slash or with traversal", () => {
    const re = objectPrefixRE(consoleRepo);
    expect(
      re.test(
        "pr-logs/pull/openshift_console/1/pull-ci-openshift-console-main-e2e/1",
      ),
    ).toBe(false);
    expect(re.test("pr-logs/pull/openshift_console/1/../../secret/1/")).toBe(
      false,
    );
  });

  it("rejects a prefix for a different repo", () => {
    expect(
      objectPrefixRE(operator).test(
        "pr-logs/pull/openshift_console/1/pull-ci-openshift-console-main-e2e-gcp/1/",
      ),
    ).toBe(false);
  });
});

describe("branch extraction from a job name", () => {
  it("extracts main and release branches", () => {
    expect(
      branchFromJobName(
        consoleRepo,
        "pull-ci-openshift-console-main-e2e-gcp-console",
      ),
    ).toBe("main");
    expect(
      branchFromJobName(
        consoleRepo,
        "pull-ci-openshift-console-release-5.1-e2e-cypress",
      ),
    ).toBe("release-5.1");
  });

  it("returns null when the job name does not match the repo prefix", () => {
    expect(
      branchFromJobName(operator, "pull-ci-openshift-console-main-e2e-gcp"),
    ).toBeNull();
    expect(
      branchFromJobName(consoleRepo, "periodic-something-else"),
    ).toBeNull();
  });

  it("returns null for a branch that is neither main nor release-X.Y", () => {
    expect(
      branchFromJobName(consoleRepo, "pull-ci-openshift-console-feature-x-e2e"),
    ).toBeNull();
  });

  it("captures the job suffix in the second group", () => {
    const match = branchJobRE(consoleRepo).exec(
      "pull-ci-openshift-console-main-e2e-gcp-console",
    );
    expect(match?.[2]).toBe("e2e-gcp-console");
  });
});
