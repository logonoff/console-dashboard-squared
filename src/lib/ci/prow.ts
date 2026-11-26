/**
 * Prow job-history scraper.
 *
 * Prow job-history pages embed build metadata as:
 *   var allBuilds = [{...}, ...];
 *
 * Each page holds 20 builds. Pagination uses a ?buildId= query param
 * that must be compared as BigInt (values exceed Number.MAX_SAFE_INTEGER).
 */

import { USER_AGENT } from "../constants";
import type { Build, BuildId, ProwResult } from "./types";

const PROW_BASE = "https://prow.ci.openshift.org";
const TIMEOUT_MS = 30_000;
const MAX_PAGES = 8;

// ---------------------------------------------------------------------------
// Types matching the embedded JSON shape
// ---------------------------------------------------------------------------

export interface ProwBuild {
  SpyglassLink: string;
  ID: string;
  Started: string;
  Duration?: number; // nanoseconds as a JS number (loses precision for very large values)
  Result: string;
  Refs?: {
    base_ref?: string;
    pulls?: {
      number?: number;
      author?: string;
      title?: string;
      link?: string;
      sha?: string;
    }[];
  };
}

// ---------------------------------------------------------------------------
// HTML helpers
// ---------------------------------------------------------------------------

function extractAllBuilds(html: string): ProwBuild[] {
  const m = /var\s+allBuilds\s*=\s*(?<json>\[[\s\S]*?\]);\s*\n/.exec(html);
  if (!m?.groups) {
    return [];
  }
  try {
    return JSON.parse(m.groups.json) as ProwBuild[];
  } catch {
    return [];
  }
}

/**
 * Returns the ?buildId= for the "older runs" link: the page's buildId
 * that is BigInt-less-than the current oldest build's id.
 */
function extractOlderBuildId(html: string, oldestId: BuildId): string | null {
  const matches = [...html.matchAll(/\?buildId=(?<id>\d+)/g)]
    .map((m) => m.groups?.id)
    .filter((id): id is string => id !== undefined);
  const oldestBig = BigInt(oldestId);
  const smaller = matches
    .map(BigInt)
    .filter((id) => id < oldestBig)
    .toSorted((a, b) => (a > b ? -1 : a < b ? 1 : 0)); // descending → pick the highest one < oldest
  return smaller.length > 0 ? String(smaller[0]) : null;
}

// SpyglassLink: "/view/gs/<bucket>/pr-logs/pull/openshift_console/<pr>/<job>/<id>"
// The bucket segment is stripped generically (not pinned to the current
// bucket name) because job-history entries for older builds can still carry
// a bucket that has since been retired/renamed. Falling back to the current
// bucket in gcs.ts naturally yields an empty listing for those builds, which
// analyze.ts already reports as "no-artifact" rather than a hard error.
const SPYGLASS_GCS_PREFIX_RE = /^\/view\/gs\/[^/]+\//;

export function prowToBuild(raw: ProwBuild, jobName: string): Build {
  const pull = raw.Refs?.pulls?.[0];
  const objectPrefix = raw.SpyglassLink.replace(
    SPYGLASS_GCS_PREFIX_RE,
    "",
  ).replace(/\/?$/, "/");
  return {
    id: raw.ID,
    jobName,
    result: (raw.Result as ProwResult | undefined) ?? "ERROR",
    startedIso: raw.Started,
    startedMs: raw.Started ? new Date(raw.Started).getTime() : 0,
    durationMs: Math.floor((raw.Duration ?? 0) / 1_000_000),
    prNumber: pull?.number ?? null,
    prTitle: pull?.title ?? null,
    prAuthor: pull?.author ?? null,
    baseRef: raw.Refs?.base_ref ?? "",
    objectPrefix,
    spyglassUrl: `${PROW_BASE}${raw.SpyglassLink}`,
  };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Fetch all builds for a job within the given time window (inclusive).
 *
 * Iterates prow job-history pages, stopping when the oldest build on a page
 * predates cutoffMs, no older-page link is found, or the page limit is reached.
 */
export async function fetchBuildsInWindow(opts: {
  jobName: string;
  cutoffMs: number;
  maxPages?: number;
}): Promise<{ builds: Build[]; pagesFetched: number; truncated: boolean }> {
  const { jobName, cutoffMs, maxPages = MAX_PAGES } = opts;
  const baseUrl = `${PROW_BASE}/job-history/gs/test-platform-results-public/pr-logs/directory/${encodeURIComponent(jobName)}`;

  const builds: Build[] = [];
  let pagesFetched = 0;
  let nextBuildId: string | null = null;
  let truncated = false;

  for (let page = 0; page < maxPages; page += 1) {
    const url = nextBuildId ? `${baseUrl}?buildId=${nextBuildId}` : baseUrl;

    const res = await fetch(url, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
      redirect: "error",
      headers: { "User-Agent": USER_AGENT },
    });
    if (!res.ok) {
      throw new Error(`Prow job-history ${jobName}: HTTP ${res.status}`);
    }
    const html = await res.text();
    pagesFetched += 1;

    const rawBuilds = extractAllBuilds(html);
    if (rawBuilds.length === 0) {
      break;
    }

    const oldest = rawBuilds.at(-1);
    if (!oldest) {
      break;
    }
    // Track the oldest id before filtering for pagination
    const oldestId = oldest.ID;

    for (const raw of rawBuilds) {
      const startedMs = raw.Started ? new Date(raw.Started).getTime() : 0;
      if (startedMs >= cutoffMs) {
        builds.push(prowToBuild(raw, jobName));
      }
    }

    // If the oldest build on this page is before the cutoff we're done
    const oldestMs = oldest.Started ? new Date(oldest.Started).getTime() : 0;

    if (oldestMs < cutoffMs) {
      break;
    }

    nextBuildId = extractOlderBuildId(html, oldestId);
    if (!nextBuildId) {
      break;
    }
    if (page === maxPages - 1) {
      truncated = true;
    }
  }

  return { builds, pagesFetched, truncated };
}
