import { getCache } from "@/lib/cache";
import { hourBucket, keys, TTL } from "@/lib/cache/keys";
import { fetchCatalog } from "@/lib/ci/catalog";
import {
  booleanParam,
  errorResponse,
  HttpError,
  integerParam,
} from "@/lib/ci/params";
import { fetchBuildsInWindow } from "@/lib/ci/prow";
import { jobNameRE, parseRepoParam } from "@/lib/ci/repository";

export const maxDuration = 30;

/** Validate that a job name is in the catalog to prevent SSRF via prow URL. */
async function isKnownJob(
  jobName: string,
  repoSlug: string,
  cache: ReturnType<typeof getCache>,
  repo: NonNullable<ReturnType<typeof parseRepoParam>>,
): Promise<boolean> {
  const branches = await cache.getOrLoad(
    keys.catalog(repoSlug),
    TTL.CATALOG,
    () => fetchCatalog(repo),
  );
  return branches.some((b) => b.jobs.some((j) => j.name === jobName));
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  try {
    const jobName = url.searchParams.get("job") ?? "";
    const days = integerParam(url.searchParams, "days", 14, 1, 90);
    const force = booleanParam(url.searchParams, "force");

    const repoSlug = url.searchParams.get("repo") ?? "";
    const repo = parseRepoParam(repoSlug);
    if (!repo) {
      throw new HttpError(`Unknown repo "${repoSlug}"`, 400);
    }

    if (!jobNameRE(repo).test(jobName)) {
      throw new HttpError("Invalid job name", 400);
    }

    const cache = getCache();

    if (!(await isKnownJob(jobName, repo.repo, cache, repo))) {
      throw new HttpError(`Unknown job: ${jobName}`, 400);
    }

    const nowMs = Date.now();
    const cutoffMs = nowMs - days * 24 * 60 * 60 * 1000;
    const bucket = hourBucket(cutoffMs);

    const result = await cache.getOrLoad(
      keys.runs(jobName, days, bucket),
      TTL.RUNS,
      () =>
        fetchBuildsInWindow({ jobName, cutoffMs }).then((r) => ({
          ...r,
          windowDays: days,
          windowStartIso: new Date(cutoffMs).toISOString(),
          windowEndIso: new Date(nowMs).toISOString(),
          job: jobName,
        })),
      { force },
    );
    return Response.json(result);
  } catch (err) {
    return errorResponse(err);
  }
}
