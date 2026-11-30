/**
 * Resolve the current in-development OpenShift version by finding the
 * lowest-numbered release branch that tracks `main`.
 *
 * Per the team's convention: the dev version is the lowest release-X.Y branch
 * whose HEAD SHA equals main's HEAD SHA. If none match exactly (e.g. shortly
 * after a branch cut when main has new commits), falls back to the
 * highest-numbered branch that is still an ancestor of main, via the GitHub
 * compare API (ahead_by === 0 means the branch has no commits of its own).
 *
 * This value is load-bearing: it determines whether a release branch is a
 * z-stream (below dev version → X.Y.z) or a trunk (>= dev version → X.Y.0).
 */

import { USER_AGENT } from "../constants";
import type { Repository } from "./repository";
import type { DevVersionResult, DevVersionVia } from "./types";

const GITHUB_API = "https://api.github.com";
const TIMEOUT_MS = 15_000;
/** Compare calls to spend on the fallback; the dev branch is always near the top. */
const DEV_BRANCH_PROBE_LIMIT = 10;

function getGitHubHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/vnd.github.v3+json",
    "User-Agent": USER_AGENT,
  };
  const token = process.env.GITHUB_TOKEN;
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

function parseSemver(branch: string): [number, number] | null {
  const m = /^release-(?<major>\d+)\.(?<minor>\d+)$/.exec(branch);
  if (!m?.groups) {
    return null;
  }
  return [Number(m.groups.major), Number(m.groups.minor)];
}

function semverLt(a: [number, number], b: [number, number]): boolean {
  return a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);
}

/** A release-X.Y branch with its version already parsed. */
interface ReleaseBranch {
  name: string;
  version: [number, number];
}

/**
 * Release branches in ascending semver order, ignoring non-release-X.Y names.
 * The parsed version travels with the name so no caller has to re-parse it and
 * then handle a null that filtering has already ruled out.
 */
function sortedReleaseBranches(names: string[]): ReleaseBranch[] {
  return names
    .flatMap((name) => {
      const version = parseSemver(name);
      return version ? [{ name, version }] : [];
    })
    .toSorted(
      (a, b) => a.version[0] - b.version[0] || a.version[1] - b.version[1],
    );
}

async function fetchBranches(
  repo: Repository,
): Promise<{ name: string; sha: string }[]> {
  const branches: { name: string; sha: string }[] = [];
  let page = 1;
  for (;;) {
    const res = await fetch(
      `${GITHUB_API}/repos/${repo.repo}/branches?per_page=100&page=${page}`,
      { signal: AbortSignal.timeout(TIMEOUT_MS), headers: getGitHubHeaders() },
    );
    if (!res.ok) {
      throw new Error(`GitHub branches: HTTP ${res.status}`);
    }
    const data = (await res.json()) as {
      name: string;
      commit: { sha: string };
    }[];
    for (const b of data) {
      branches.push({ name: b.name, sha: b.commit.sha });
    }
    if (data.length < 100) {
      break;
    }
    page += 1;
  }
  return branches;
}

async function isAncestor(
  repo: Repository,
  base: string,
  head: string,
): Promise<boolean> {
  // ahead_by === 0 means `head` has no commits that `base` doesn't → head tracks base
  const res = await fetch(
    `${GITHUB_API}/repos/${repo.repo}/compare/${base}...${head}`,
    { signal: AbortSignal.timeout(TIMEOUT_MS), headers: getGitHubHeaders() },
  );
  if (!res.ok) {
    throw new Error(`GitHub compare: HTTP ${res.status}`);
  }
  const data = (await res.json()) as { ahead_by: number };
  return data.ahead_by === 0;
}

function devVersionResult(
  branch: ReleaseBranch,
  resolvedVia: DevVersionVia,
): DevVersionResult {
  const [major, minor] = branch.version;
  return {
    version: `${major}.${minor}`,
    jiraVersion: `${major}.${minor}.0`,
    sourceBranch: branch.name,
    resolvedVia,
  };
}

export async function resolveDevVersion(
  repo: Repository,
): Promise<DevVersionResult> {
  const branches = await fetchBranches(repo);
  const mainSha = branches.find((b) => b.name === "main")?.sha;
  if (!mainSha) {
    throw new Error("Could not find main branch on GitHub");
  }

  const releaseBranches = sortedReleaseBranches(branches.map((b) => b.name));
  const shaMap = new Map(branches.map((b) => [b.name, b.sha]));

  // Fast path: find the lowest release branch with the same SHA as main
  for (const branch of releaseBranches) {
    if (shaMap.get(branch.name) === mainSha) {
      return devVersionResult(branch, "sha");
    }
  }

  // Slow path: main has advanced since the branch cut, so no branch matches
  // main's SHA. The dev branch is then the release branch tracking main most
  // closely — the HIGHEST-numbered ancestor of main.
  //
  // Not the lowest, and not via binary search: "is an ancestor of main" is not
  // monotonic over the branch list. A branch cut years ago that never received
  // a backport has no commits of its own and so is an ancestor too, while the
  // actively maintained branches between it and main are not. Searching upward
  // from the bottom lands on that stale branch and would classify every newer
  // release as trunk.
  const newestFirst = releaseBranches.toReversed();
  for (const candidate of newestFirst.slice(0, DEV_BRANCH_PROBE_LIMIT)) {
    if (await isAncestor(repo, "main", candidate.name)) {
      return devVersionResult(candidate, "compare");
    }
  }

  return {
    version: "",
    jiraVersion: "",
    sourceBranch: "",
    resolvedVia: "unavailable",
  };
}

/**
 * Given the resolved dev version, compute the Jira version string for any
 * release branch.
 *
 * release-X.Y where X.Y >= devVersion → "X.Y.0" (trunk / development)
 * release-X.Y where X.Y <  devVersion → "X.Y.z" (z-stream)
 * main                                → devVersion + ".0"
 */
export function branchToJiraVersion(
  branch: string,
  devVersion: DevVersionResult,
): string | null {
  if (devVersion.resolvedVia === "unavailable") {
    return null;
  }

  if (branch === "main") {
    return devVersion.jiraVersion;
  }

  const ver = parseSemver(branch);
  if (!ver) {
    return null;
  }
  const devVer = parseSemver(devVersion.sourceBranch);
  if (!devVer) {
    return null;
  }

  if (!semverLt(ver, devVer)) {
    // At or above dev version → trunk: X.Y.0
    return `${ver[0]}.${ver[1]}.0`;
  }
  // Below dev version → z-stream: X.Y.z
  return `${ver[0]}.${ver[1]}.z`;
}
