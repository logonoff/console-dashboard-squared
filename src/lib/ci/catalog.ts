/**
 * Branch and job discovery from the GCS directory listing.
 *
 * One GCS call enumerates all pr-logs/directory/ prefixes,
 * yielding both the branch set and every job suffix for every branch.
 *
 * This is entirely dynamic — no hardcoded job names or branch lists.
 */

import { gcsListPage } from "./gcs";
import {
  branchJobRE,
  catalogPrefix,
  jobPrefix,
  type Repository,
} from "./repository";
import type { BranchEntry, JobRef } from "./types";

/** Page cap for the last-run scan — 20 000 runs is far beyond any retention. */
const JOB_LAST_RUN_MAX_PAGES = 20;

/**
 * Numeric parts of a `release-X.Y` branch name. Only ever called on names
 * `branchJobRE` already matched, and only after `main` has been ordered out.
 */
function releaseTuple(branch: string): [number, number] {
  const [major, minor] = branch.slice("release-".length).split(".");
  return [Number(major), Number(minor)];
}

export async function fetchCatalog(repo: Repository): Promise<BranchEntry[]> {
  const dirPrefix = catalogPrefix(repo);
  const branchJobPattern = branchJobRE(repo);
  const jPrefix = jobPrefix(repo);

  let pageToken: string | undefined;
  const branchMap = new Map<string, Map<string, JobRef>>();

  do {
    const page = await gcsListPage({
      prefix: dirPrefix,
      delimiter: "/",
      pageToken,
      fields: "prefixes,nextPageToken",
    });

    for (const pfx of page.prefixes) {
      const segments = pfx.replace(/\/$/, "").split("/");
      // oxlint-disable-next-line unicorn/prefer-at -- .at() widens to string | undefined, adding a fallback branch that split() can never reach
      const segment = segments[segments.length - 1];
      const m = segment.match(branchJobPattern);
      if (!m) {
        continue;
      }
      const [, branch, suffix] = m;
      if (!branchMap.has(branch)) {
        branchMap.set(branch, new Map());
      }
      const jobName = `${jPrefix}${branch}-${suffix}`;
      branchMap.get(branch)?.set(suffix, {
        branch,
        suffix,
        name: jobName,
        lastRunIso: null,
      });
    }

    pageToken = page.nextPageToken;
  } while (pageToken);

  // Sort branches: main first, then release branches descending by semver
  const sorted = [...branchMap.entries()].toSorted(([a], [b]) => {
    if (a === "main") {
      return -1;
    }
    if (b === "main") {
      return 1;
    }
    const [aMaj, aMin] = releaseTuple(a);
    const [bMaj, bMin] = releaseTuple(b);
    return bMaj - aMaj || bMin - aMin;
  });

  return sorted.map(([branch, jobMap]) => ({
    id: branch,
    jobs: [...jobMap.values()],
  }));
}

/**
 * Fetch the most-recent object mtime for a job's directory listing,
 * used to annotate each job picker option with a "last run" date so
 * retired jobs (e.g. e2e-playwright after the rename) are visibly stale.
 */
export async function fetchJobLastRun(jobName: string): Promise<string | null> {
  try {
    // GCS lists lexicographically and the entries are fixed-width 19-digit
    // build IDs, so page 1 holds the OLDEST runs. Reading only it would report
    // a months-old date for any job whose retained history exceeds a page, and
    // ControlBar would badge a busy job as stale.
    let pageToken: string | undefined;
    let pages = 0;
    let latest: string | null = null;
    do {
      const page = await gcsListPage({
        prefix: `pr-logs/directory/${jobName}/`,
        fields: "items(updated),nextPageToken",
        maxResults: 1000,
        pageToken,
      });
      // Items are not sorted by updated — find the max
      for (const item of page.items) {
        if (item.updated && (!latest || item.updated > latest)) {
          latest = item.updated;
        }
      }
      pageToken = page.nextPageToken;
      pages += 1;
    } while (pageToken && pages < JOB_LAST_RUN_MAX_PAGES);
    return latest;
  } catch {
    return null;
  }
}
