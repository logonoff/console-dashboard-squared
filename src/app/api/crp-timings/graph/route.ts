import { getCache } from "@/lib/cache";
import { hourBucket, keys, TTL } from "@/lib/cache/keys";
import { fetchCatalog } from "@/lib/ci/catalog";
import { pool } from "@/lib/ci/concurrency";
import { parseCrpBuild } from "@/lib/ci/crp";
import {
  crpChartRows,
  crpLoadOption,
  crpTrendOption,
  crpTrendRows,
  timingAttemptLabel,
} from "@/lib/ci/crpCharts";
import { loadCrpTimings } from "@/lib/ci/crpService";
import { renderCrpSvg } from "@/lib/ci/crpSvg";
import { summarizeTiming } from "@/lib/ci/crpTimings";
import { gcsGetText } from "@/lib/ci/gcs";
import {
  booleanParam,
  errorResponse,
  HttpError,
  integerParam,
} from "@/lib/ci/params";
import { fetchBuildsInWindow } from "@/lib/ci/prow";
import {
  branchFromJobName,
  jobNameRE,
  REPOSITORIES,
} from "@/lib/ci/repository";
import type { Build } from "@/lib/ci/types";

export const runtime = "nodejs";
export const maxDuration = 60;
const GRAPH_MAX_PAGES = 32;
const GRAPH_MAX_RUNS = 512;

/**
 * The `buildId`/`pr` pair, or null when neither was supplied. The two are
 * co-required, so they are validated together and travel together — a
 * separate null check at each use site could never fire.
 */
function explicitBuildRef(
  params: URLSearchParams,
): { id: string; pr: string } | null {
  const id = params.get("buildId");
  const pr = params.get("pr");
  if (id === null && pr === null) {
    return null;
  }
  if (
    id === null ||
    pr === null ||
    !/^\d{15,25}$/.test(id) ||
    !/^[1-9]\d{0,8}$/.test(pr)
  ) {
    throw new HttpError(
      "buildId (15–25 digits) and pr (positive integer) must be supplied together",
      400,
    );
  }
  return { id, pr };
}

async function explicitBuild(
  job: string,
  pr: string,
  id: string,
): Promise<Build> {
  const prefix = `pr-logs/pull/openshift_console/${pr}/${job}/${id}/`;
  const validated = parseCrpBuild(
    { id, objectPrefix: prefix, result: "SUCCESS" },
    job,
  );
  const [startedText, finishedText] = await Promise.all([
    gcsGetText(`${prefix}started.json`),
    gcsGetText(`${prefix}finished.json`),
  ]);
  if (!startedText) {
    throw new HttpError("Build not found", 404);
  }
  if (!finishedText) {
    throw new HttpError("Build has not finished", 409);
  }
  const started = JSON.parse(startedText) as { timestamp?: unknown };
  const finished = JSON.parse(finishedText) as { result?: unknown };
  if (
    typeof started.timestamp !== "number" ||
    !Number.isFinite(started.timestamp) ||
    started.timestamp < 0 ||
    started.timestamp > 8_640_000_000_000
  ) {
    throw new HttpError("Invalid build start timestamp", 502);
  }
  const startedMs = started.timestamp * 1000;
  return {
    ...parseCrpBuild({ ...validated, result: finished.result }, job),
    jobName: job,
    startedMs,
    startedIso: new Date(startedMs).toISOString(),
    durationMs: 0,
    prNumber: Number(pr),
    prTitle: null,
    prAuthor: null,
    baseRef: branchFromJobName(REPOSITORIES["openshift/console"], job) ?? "",
    spyglassUrl: `https://prow.ci.openshift.org/view/gs/test-platform-results-public/${prefix}`,
  };
}

export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  try {
    const repo = REPOSITORIES["openshift/console"];
    if (params.has("repo") && params.get("repo") !== repo.repo) {
      throw new HttpError(
        "CRP graphs are only available for openshift/console",
        400,
      );
    }
    const jobs = [...new Set(params.getAll("job"))];
    if (
      jobs.length === 0 ||
      jobs.length > 64 ||
      jobs.some((job) => !jobNameRE(repo).test(job))
    ) {
      throw new HttpError("Invalid Console job", 400);
    }
    const [job] = jobs;
    const view = params.get("view") ?? "trend";
    if (view !== "trend" && view !== "loads") {
      throw new HttpError("view must be trend or loads", 400);
    }
    if (view === "loads" && jobs.length !== 1) {
      throw new HttpError("Repeated-load graphs require exactly one job", 400);
    }
    const metric = params.get("metric") ?? "sum";
    if (!metric.trim() || metric.length > 500) {
      throw new HttpError("Invalid timing metric", 400);
    }
    const days = integerParam(params, "days", 14, 1, 90);
    const width = integerParam(params, "width", 1200, 640, 2400);
    const height = integerParam(params, "height", 600, 320, 1400);
    const hideWithoutTimings = booleanParam(params, "hideWithoutTimings");
    const force = booleanParam(params, "force");
    const retry = params.has("retry")
      ? integerParam(params, "retry", 0, 0, 1000)
      : null;
    const explicit = explicitBuildRef(params);
    const id = explicit?.id ?? null;
    if (view === "trend" && (id !== null || retry !== null)) {
      throw new HttpError("buildId, pr, and retry require view=loads", 400);
    }

    const cache = getCache();
    const catalog = await cache.getOrLoad(
      keys.catalog(repo.repo),
      TTL.CATALOG,
      () => fetchCatalog(repo),
    );
    const knownJobs = new Set(
      catalog.flatMap((branch) => branch.jobs.map((entry) => entry.name)),
    );
    for (const name of jobs) {
      if (!knownJobs.has(name)) {
        throw new HttpError(`Unknown job: ${name}`, 400);
      }
    }
    let builds: Build[];
    let historyTruncated = false;
    if (explicit) {
      builds = [await explicitBuild(job, explicit.pr, explicit.id)];
    } else {
      const cutoffMs = Date.now() - days * 86_400_000;
      const bucket = hourBucket(cutoffMs);
      const histories = await pool(
        jobs.map((name) => async () => {
          // Reuse complete dashboard history, but not its eight-page partial cache.
          const cachedRuns = force
            ? undefined
            : await cache.get<Awaited<ReturnType<typeof fetchBuildsInWindow>>>(
                keys.runs(name, days, bucket),
              );
          const runs =
            cachedRuns && !cachedRuns.truncated
              ? cachedRuns
              : await cache.getOrLoad(
                  keys.graphRuns(name, days, bucket),
                  TTL.RUNS,
                  () =>
                    fetchBuildsInWindow({
                      jobName: name,
                      cutoffMs,
                      maxPages: GRAPH_MAX_PAGES,
                    }),
                  { force },
                );
          return {
            ...runs,
            builds: runs.builds.map((build) => ({
              ...build,
              ...parseCrpBuild(build, name),
            })),
          };
        }),
        4,
      );
      const combined = histories.flatMap((history) => history.builds);
      historyTruncated =
        histories.some((history) => history.truncated) ||
        combined.length > GRAPH_MAX_RUNS;
      builds = combined
        .toSorted((a, b) => b.startedMs - a.startedMs)
        .slice(0, GRAPH_MAX_RUNS);
    }
    const results = await pool(
      builds.map((build) => () => loadCrpTimings(build, force)),
      4,
    );
    // An exported image has no error drawer; report incomplete data explicitly.
    const errors = results.filter((result) => result.error);
    if (errors.length > 0) {
      throw new HttpError(
        `Could not read timing data for ${errors.length} runs: ${errors[0].error}`,
        502,
      );
    }
    const rows = crpChartRows({ builds, results });
    const trendRows = crpTrendRows(rows, metric, hideWithoutTimings);
    const selected = rows.findLast((row) => row.latest);
    const attempt =
      retry === null
        ? selected?.latest
        : selected?.result?.attempts.find((entry) => entry.retry === retry);
    const noData = new HttpError(
      "No timings found for the requested graph, metric, or retry",
      404,
    );
    // Each view narrows its own inputs before building the chart, so the
    // subtitle never has to re-check values the 404 guard already proved.
    let option;
    let title;
    let context;
    if (view === "trend") {
      if (!trendRows.some((row) => row.stats !== null)) {
        throw noData;
      }
      option = crpTrendOption(trendRows, metric, {
        timeZone: "UTC",
        textColor: "#151515",
        interactive: false,
      });
      title = "CRP-blame: mean duration across runs";
      context = `${trendRows.length} runs · ${days} days requested · UTC`;
    } else {
      if (!selected || !attempt || !summarizeTiming(attempt, metric)) {
        throw noData;
      }
      option = crpLoadOption(attempt, metric, "#151515");
      title = "CRP-blame: repeated page loads";
      context = `Build ${selected.build.id} · ${timingAttemptLabel(attempt.retry)}`;
    }
    context += historyTruncated ? " · History truncated" : "";
    const svg = renderCrpSvg(option, {
      width,
      height,
      title,
      subtitle: `${metric}\n${jobs.length === 1 ? job : `${jobs.length} Console jobs`}\n${context}`,
    });
    return new Response(svg, {
      headers: {
        "Content-Type": "image/svg+xml; charset=utf-8",
        "Content-Disposition": `inline; filename="crp-timings-${view}.svg"`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "X-CI-History-Truncated": String(historyTruncated),
        "X-CI-Runs-Analyzed": String(builds.length),
      },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
