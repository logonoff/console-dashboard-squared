/**
 * GET /api/bulk-prompt
 *
 * Returns a ready-to-paste LLM triage prompt as text/markdown.
 * Intended for programmatic use (Claude skills, scripts, CI automation).
 *
 * Query parameters:
 *   repo   Repository slug (required). e.g. openshift/console
 *   job    Full prow job name (single-branch mode).
 *          e.g. pull-ci-openshift-console-release-5.0-e2e-gcp-console
 *   suffix Job suffix common to all branches (aggregate mode).
 *          e.g. e2e-gcp-console  — fetches every branch that has this suffix.
 *   days   Window in days (1–90, default 14).
 *   force  Set to "1" to bypass the immutable run cache.
 *   showLowSample Set to "1" to include suites the dashboard hides by
 *          default: fewer than 3 runs, failures from only one PR, or no
 *          failures at all (healthy suites). Default: hidden.
 *   showCiSteps  Set to "1" to include ci-operator step graph results
 *          (infrastructure steps, not test suites). Default: hidden.
 *   qeFixesOnly  Set to "1" to restrict the prompt to suites with a
 *          QE-agent fix patch (even if unverified). Default: off.
 *
 * The three filter switches mirror the dashboard ControlBar toggles, so a
 * prompt URL copied from the dashboard produces the same suite table the
 * user sees there.
 *
 * Exactly one of `job` or `suffix` is required.
 * Returns 400 on invalid input, 404 when no jobs match suffix.
 * Returns text/markdown on success.
 *
 * Example (single branch):
 *   curl "http://localhost:3000/api/bulk-prompt?repo=openshift/console&job=pull-ci-openshift-console-release-5.0-e2e-gcp-console&days=14"
 *
 * Example (aggregate):
 *   curl "http://localhost:3000/api/bulk-prompt?repo=openshift/console&suffix=e2e-gcp-console&days=14"
 */

import { getCache } from "@/lib/cache";
import { keys, TTL } from "@/lib/cache/keys";
import { aggregate } from "@/lib/ci/aggregate";
import { fetchCatalog } from "@/lib/ci/catalog";
import { pool } from "@/lib/ci/concurrency";
import { AGGREGATE_BRANCH } from "@/lib/ci/constants";
import { resolveDevVersion } from "@/lib/ci/devVersion";
import {
  booleanParam,
  errorResponse,
  HttpError,
  integerParam,
  positiveIntEnv,
} from "@/lib/ci/params";
import { fetchBuildsInWindow } from "@/lib/ci/prow";
import {
  aggregateJobPattern,
  jobNameRE,
  parseRepoParam,
  type Repository,
} from "@/lib/ci/repository";
import { loadRunResult } from "@/lib/ci/runService";
import type { Build, JobRef } from "@/lib/ci/types";
import { generateBulkTriagePrompt } from "@/lib/jira/bulkPrompt";

export const maxDuration = 60;

const CONCURRENCY = positiveIntEnv(process.env.CI_MAX_CONCURRENCY, 6);
const SUFFIX_RE = /^[a-z0-9][a-z0-9-]*[a-z0-9]$/;

/**
 * Which of the two mutually exclusive selectors the caller supplied.
 * Resolved before any upstream call so an invalid request costs no fetches.
 */
type Selector =
  | { mode: "aggregate"; suffix: string }
  | { mode: "single"; job: string };

function parseSelector(params: URLSearchParams, repo: Repository): Selector {
  const job = params.get("job");
  const suffix = params.get("suffix");
  if (job && suffix) {
    throw new HttpError("Provide only one of job or suffix, not both", 400);
  }
  if (suffix) {
    if (!SUFFIX_RE.test(suffix)) {
      throw new HttpError("Invalid suffix", 400);
    }
    return { mode: "aggregate", suffix };
  }
  if (job) {
    if (!jobNameRE(repo).test(job)) {
      throw new HttpError("Invalid job name", 400);
    }
    return { mode: "single", job };
  }
  throw new HttpError(
    "Provide either ?job=<full-job-name> or ?suffix=<job-suffix>",
    400,
  );
}

async function buildPrompt(url: URL): Promise<Response> {
  const days = integerParam(url.searchParams, "days", 14, 1, 90);
  const force = booleanParam(url.searchParams, "force");
  const options = {
    showLowSample: booleanParam(url.searchParams, "showLowSample"),
    showCiSteps: booleanParam(url.searchParams, "showCiSteps"),
    qeFixesOnly: booleanParam(url.searchParams, "qeFixesOnly"),
  };

  const repoSlug = url.searchParams.get("repo") ?? "";
  const repo = parseRepoParam(repoSlug);
  if (!repo) {
    throw new HttpError(`Unknown repo "${repoSlug}"`, 400);
  }

  const selector = parseSelector(url.searchParams, repo);

  const cache = getCache();
  const branches = await cache.getOrLoad(
    keys.catalog(repo.repo),
    TTL.CATALOG,
    () => fetchCatalog(repo),
  );

  let jobRefs: JobRef[];
  let effectiveJob: JobRef;

  if (selector.mode === "aggregate") {
    const { suffix } = selector;
    jobRefs = branches.flatMap((b) =>
      b.jobs.filter((j) => j.suffix === suffix),
    );
    if (jobRefs.length === 0) {
      throw new HttpError(`No jobs found with suffix: ${suffix}`, 404);
    }
    effectiveJob = {
      branch: AGGREGATE_BRANCH,
      suffix,
      name: aggregateJobPattern(repo, suffix),
      lastRunIso: null,
    };
  } else {
    const found = branches
      .flatMap((b) => b.jobs)
      .find((j) => j.name === selector.job);
    if (!found) {
      throw new HttpError(`Unknown job: ${selector.job}`, 400);
    }
    jobRefs = [found];
    effectiveJob = found;
  }

  // Fetch builds for all relevant job refs in parallel
  const cutoffMs = Date.now() - days * 24 * 60 * 60 * 1000;
  const buildArrays = await Promise.all(
    jobRefs.map((jr) =>
      fetchBuildsInWindow({ jobName: jr.name, cutoffMs }).then((r) => r.builds),
    ),
  );
  const allBuilds: Build[] = buildArrays.flat();

  // Analyze all builds with bounded concurrency, respecting the immutable cache
  const runs = await pool(
    allBuilds.map((build) => () => loadRunResult(build, force)),
    CONCURRENCY,
  );

  const analysis = aggregate(effectiveJob, allBuilds, runs, days, repo);

  const devVersion = await cache.getOrLoad(
    keys.devVersion(repo.repo),
    TTL.DEV_VERSION,
    () => resolveDevVersion(repo),
  );

  const prompt = generateBulkTriagePrompt(analysis, devVersion, repo, options);
  const slug = effectiveJob.suffix;
  const filename = `bulk-triage-${slug}-${days}d.md`;

  return new Response(prompt, {
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      "Content-Disposition": `inline; filename="${filename}"`,
    },
  });
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  try {
    return await buildPrompt(url);
  } catch (err) {
    return errorResponse(err);
  }
}
