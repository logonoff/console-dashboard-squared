import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { consoleRepo } from "@/testing/fixtures";
import { branchToJiraVersion, resolveDevVersion } from "./devVersion";
import type { DevVersionResult } from "./types";

const MAIN_SHA = "9c2fd63734abb3a3a23e4c02ae27fcbf95962e1b";

interface GitHubBranch {
  commit: { sha: string };
  name: string;
}

const branch = (name: string, sha = `sha-${name}`): GitHubBranch => ({
  commit: { sha },
  name,
});

const ok = (body: unknown): Response =>
  ({ json: () => Promise.resolve(body), ok: true, status: 200 }) as Response;

const urlOf = (input: RequestInfo | URL): string =>
  input instanceof Request ? input.url : String(input);

/** Answer the branch listing with `pages`, and every compare with `aheadBy`. */
function github(pages: GitHubBranch[][], aheadBy: Record<string, number>) {
  vi.mocked(fetch).mockImplementation((input) => {
    const url = urlOf(input);
    const page = /[?&]page=(?<n>\d+)/.exec(url)?.groups?.n;
    if (page) {
      return Promise.resolve(ok(pages[Number(page) - 1] ?? []));
    }
    const [, head] = url.split("main...");
    return Promise.resolve(ok({ ahead_by: aheadBy[head] ?? 1 }));
  });
}

/** Every URL the test's fetch mock was asked for. */
const requested = () =>
  vi.mocked(fetch).mock.calls.map(([input]) => urlOf(input));

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn<typeof fetch>());
  vi.stubEnv("GITHUB_TOKEN", "");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("resolving the in-development version from branch SHAs", () => {
  it("picks the lowest release branch whose head matches main", async () => {
    github(
      [
        [
          branch("main", MAIN_SHA),
          branch("release-5.2", MAIN_SHA),
          branch("release-5.1", MAIN_SHA),
          branch("release-5.0"),
          branch("some-feature-branch", MAIN_SHA),
        ],
      ],
      {},
    );
    await expect(resolveDevVersion(consoleRepo)).resolves.toStrictEqual({
      jiraVersion: "5.1.0",
      resolvedVia: "sha",
      sourceBranch: "release-5.1",
      version: "5.1",
    });
    expect(requested()).toHaveLength(1);
  });

  it("sorts release branches numerically, not lexically", async () => {
    github(
      [
        [
          branch("main", MAIN_SHA),
          branch("release-4.9", MAIN_SHA),
          branch("release-4.10", MAIN_SHA),
          branch("release-3.11", MAIN_SHA),
        ],
      ],
      {},
    );
    const resolved = await resolveDevVersion(consoleRepo);
    expect(resolved.sourceBranch).toBe("release-3.11");
    expect(resolved.version).toBe("3.11");
  });

  it("fails when the repository has no main branch", async () => {
    github([[branch("release-5.1")]], {});
    await expect(resolveDevVersion(consoleRepo)).rejects.toThrow(
      "Could not find main branch on GitHub",
    );
  });

  it("reads every page of a repository with more than 100 branches", async () => {
    const filler = Array.from({ length: 100 }, (_, i) =>
      branch(`feature-${i}`),
    );
    github(
      [filler, [branch("main", MAIN_SHA), branch("release-5.1", MAIN_SHA)]],
      {},
    );
    const resolved = await resolveDevVersion(consoleRepo);
    expect(resolved.sourceBranch).toBe("release-5.1");
    const urls = requested();
    expect(urls).toHaveLength(2);
    expect(urls[0]).toContain("per_page=100&page=1");
    expect(urls[1]).toContain("per_page=100&page=2");
  });

  it("reports a refused branch listing", async () => {
    vi.mocked(fetch).mockResolvedValue({ ok: false, status: 403 } as Response);
    await expect(resolveDevVersion(consoleRepo)).rejects.toThrow(
      "GitHub branches: HTTP 403",
    );
  });
});

describe("GitHub request headers", () => {
  it("sends no Authorization header when no token is configured", async () => {
    github([[branch("main", MAIN_SHA), branch("release-5.1", MAIN_SHA)]], {});
    await resolveDevVersion(consoleRepo);
    const headers = vi.mocked(fetch).mock.calls[0][1]?.headers as Record<
      string,
      string
    >;
    expect(headers.Accept).toBe("application/vnd.github.v3+json");
    expect(headers["User-Agent"]).toBe("console-dashboard-squared/1.0");
    expect(headers.Authorization).toBeUndefined();
  });

  it("authenticates with GITHUB_TOKEN when one is set", async () => {
    vi.stubEnv("GITHUB_TOKEN", "ghp_secret");
    github([[branch("main", MAIN_SHA), branch("release-5.1", MAIN_SHA)]], {});
    await resolveDevVersion(consoleRepo);
    const headers = vi.mocked(fetch).mock.calls[0][1]?.headers as Record<
      string,
      string
    >;
    expect(headers.Authorization).toBe("Bearer ghp_secret");
  });
});

describe("falling back to ancestry when main has advanced past every branch", () => {
  it("takes the highest-numbered ancestor and never reaches the stale one", async () => {
    github(
      [
        [
          branch("main", MAIN_SHA),
          branch("release-4.0"),
          branch("release-5.0"),
          branch("release-5.1"),
        ],
      ],
      { "release-4.0": 0, "release-5.0": 0, "release-5.1": 3 },
    );
    await expect(resolveDevVersion(consoleRepo)).resolves.toStrictEqual({
      jiraVersion: "5.0.0",
      resolvedVia: "compare",
      sourceBranch: "release-5.0",
      version: "5.0",
    });
    const compares = requested().filter((url) => url.includes("/compare/"));
    expect(compares).toHaveLength(2);
    expect(compares.some((url) => url.includes("release-4.0"))).toBe(false);
    expect(compares[0]).toContain("main...release-5.1");
  });

  it("stops after ten probes and reports the version as unavailable", async () => {
    const branches = Array.from({ length: 15 }, (_, i) =>
      branch(`release-5.${i}`),
    );
    github([[branch("main", MAIN_SHA), ...branches]], {});
    await expect(resolveDevVersion(consoleRepo)).resolves.toStrictEqual({
      jiraVersion: "",
      resolvedVia: "unavailable",
      sourceBranch: "",
      version: "",
    });
    expect(requested().filter((url) => url.includes("/compare/"))).toHaveLength(
      10,
    );
  });

  it("reports a refused compare", async () => {
    vi.mocked(fetch).mockImplementation((input) =>
      Promise.resolve(
        urlOf(input).includes("/compare/")
          ? ({ ok: false, status: 500 } as Response)
          : ok([branch("main", MAIN_SHA), branch("release-5.1")]),
      ),
    );
    await expect(resolveDevVersion(consoleRepo)).rejects.toThrow(
      "GitHub compare: HTTP 500",
    );
  });
});

describe("Jira versions for branches outside the release series", () => {
  const devVersion: DevVersionResult = {
    jiraVersion: "5.1.0",
    resolvedVia: "sha",
    sourceBranch: "release-5.1",
    version: "5.1",
  };

  it("has no version for a branch that is not release-X.Y", () => {
    expect(branchToJiraVersion("my-feature", devVersion)).toBeNull();
  });

  it("has no version when the resolved dev branch is not release-X.Y", () => {
    expect(
      branchToJiraVersion("release-5.0", {
        ...devVersion,
        resolvedVia: "override",
        sourceBranch: "",
      }),
    ).toBeNull();
  });
});
