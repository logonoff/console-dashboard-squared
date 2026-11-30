import { getCache } from "@/lib/cache";
import { keys, TTL } from "@/lib/cache/keys";
import { fetchCatalog } from "@/lib/ci/catalog";
import { pool } from "@/lib/ci/concurrency";
import { errorResponse, HttpError, positiveIntEnv } from "@/lib/ci/params";
import { jobNameRE, objectPrefixRE, parseRepoParam } from "@/lib/ci/repository";
import { loadRunResult } from "@/lib/ci/runService";
import type { Build, ProwResult } from "@/lib/ci/types";

export const maxDuration = 60;

const BATCH_CAP = positiveIntEnv(process.env.CI_ANALYZE_BATCH, 8);
const CONCURRENCY = positiveIntEnv(process.env.CI_MAX_CONCURRENCY, 6);
const BUILD_ID_RE = /^\d{15,25}$/;
const PROW_RESULTS = new Set<ProwResult>([
  "SUCCESS",
  "FAILURE",
  "PENDING",
  "ABORTED",
  "ERROR",
]);

interface AnalyzeBody {
  repo?: string;
  job?: string;
  builds?: unknown[];
  force?: boolean;
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const num = (v: unknown): number => (typeof v === "number" ? v : 0);

/** Validate job name is in the catalog (SSRF guard). */
async function validateJob(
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

export async function POST(req: Request) {
  let body: AnalyzeBody;
  try {
    const parsed = (await req.json()) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return Response.json({ error: "Invalid JSON" }, { status: 400 });
    }
    body = parsed;
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const {
    repo: repoSlug = "",
    job: jobName = "",
    builds = [],
    force = false,
  } = body;

  try {
    const repo = parseRepoParam(repoSlug);
    if (!repo) {
      throw new HttpError(`Unknown repo "${repoSlug}"`, 400);
    }

    const JOB_NAME_RE = jobNameRE(repo);
    const OBJECT_PREFIX_RE = objectPrefixRE(repo);

    // Validate job name structure
    if (!JOB_NAME_RE.test(jobName)) {
      throw new HttpError("Invalid job name", 400);
    }
    // Validate batch size
    if (!Array.isArray(builds) || builds.length > BATCH_CAP) {
      throw new HttpError(
        `builds must be an array of at most ${BATCH_CAP} items`,
        400,
      );
    }

    // Validate and extract each build object
    const validatedBuilds: Build[] = [];
    for (const raw of builds) {
      if (!raw || typeof raw !== "object") {
        throw new HttpError("Invalid build object", 400);
      }
      const b = raw as Record<string, unknown>;
      const id = str(b.id);
      const objectPrefix = str(b.objectPrefix);
      if (!BUILD_ID_RE.test(id)) {
        throw new HttpError(`Invalid buildId: ${id}`, 400);
      }
      // The prefix, not the job name, decides which GCS objects are read, and
      // the result is cached forever under the build ID. Both segments must
      // agree with the catalog-validated job and the validated ID, or a caller
      // could pin a forged RunResult onto any build.
      if (
        !OBJECT_PREFIX_RE.test(objectPrefix) ||
        objectPrefix.split("/")[4] !== jobName ||
        objectPrefix.split("/")[5] !== id
      ) {
        throw new HttpError(`Invalid objectPrefix: ${objectPrefix}`, 400);
      }
      const result = b.result ?? "FAILURE";
      if (!PROW_RESULTS.has(result as ProwResult)) {
        throw new HttpError(
          `Invalid prow result: ${JSON.stringify(result)}`,
          400,
        );
      }
      validatedBuilds.push({
        id,
        jobName,
        result: result as ProwResult,
        startedIso: str(b.startedIso),
        startedMs: num(b.startedMs),
        durationMs: num(b.durationMs),
        prNumber: typeof b.prNumber === "number" ? b.prNumber : null,
        prTitle: typeof b.prTitle === "string" ? b.prTitle : null,
        prAuthor: typeof b.prAuthor === "string" ? b.prAuthor : null,
        baseRef: str(b.baseRef),
        objectPrefix,
        spyglassUrl: str(b.spyglassUrl),
      });
    }

    const cache = getCache();

    // SSRF guard — validate the job name against the known catalog
    if (!(await validateJob(jobName, repo.repo, cache, repo))) {
      throw new HttpError(`Unknown job: ${jobName}`, 400);
    }

    const tasks = validatedBuilds.map(
      (build) => () => loadRunResult(build, force),
    );

    const results = await pool(tasks, CONCURRENCY);
    return Response.json({ results });
  } catch (err) {
    return errorResponse(err);
  }
}
