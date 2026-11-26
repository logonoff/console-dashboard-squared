import { getCache } from "@/lib/cache";
import { keys, TTL } from "@/lib/cache/keys";
import { analyzeBuild } from "@/lib/ci/analyze";
import { fetchCatalog } from "@/lib/ci/catalog";
import { pool } from "@/lib/ci/concurrency";
import { jobNameRE, objectPrefixRE, parseRepoParam } from "@/lib/ci/repository";
import type { Build, RunResult } from "@/lib/ci/types";

export const maxDuration = 60;

const BATCH_CAP = Number(process.env.CI_ANALYZE_BATCH ?? "8");
const CONCURRENCY = Number(process.env.CI_MAX_CONCURRENCY ?? "6");
const BUILD_ID_RE = /^\d{15,25}$/;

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
    body = (await req.json()) as AnalyzeBody;
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const {
    repo: repoSlug = "",
    job: jobName = "",
    builds = [],
    force = false,
  } = body;

  const repo = parseRepoParam(repoSlug);
  if (!repo) {
    return Response.json(
      { error: `Unknown repo "${repoSlug}"` },
      { status: 400 },
    );
  }

  const JOB_NAME_RE = jobNameRE(repo);
  const OBJECT_PREFIX_RE = objectPrefixRE(repo);

  // Validate job name structure
  if (!JOB_NAME_RE.test(jobName)) {
    return Response.json({ error: "Invalid job name" }, { status: 400 });
  }
  // Validate batch size
  if (!Array.isArray(builds) || builds.length > BATCH_CAP) {
    return Response.json(
      { error: `builds must be an array of at most ${BATCH_CAP} items` },
      { status: 400 },
    );
  }

  // Validate and extract each build object
  const validatedBuilds: Build[] = [];
  for (const raw of builds) {
    if (!raw || typeof raw !== "object") {
      return Response.json({ error: "Invalid build object" }, { status: 400 });
    }
    const b = raw as Record<string, unknown>;
    const id = str(b.id);
    const objectPrefix = str(b.objectPrefix);
    if (!BUILD_ID_RE.test(id)) {
      return Response.json(
        { error: `Invalid buildId: ${id}` },
        { status: 400 },
      );
    }
    if (!OBJECT_PREFIX_RE.test(objectPrefix)) {
      return Response.json(
        { error: `Invalid objectPrefix: ${objectPrefix}` },
        { status: 400 },
      );
    }
    validatedBuilds.push({
      id,
      jobName,
      result: (b.result as Build["result"] | undefined) ?? "FAILURE",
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
    return Response.json({ error: `Unknown job: ${jobName}` }, { status: 400 });
  }

  const tasks = validatedBuilds.map((build) => async (): Promise<RunResult> => {
    // Return cached result for immutable terminal builds
    if (!force) {
      const cached = await cache.get<RunResult>(keys.runResult(build.id));
      if (cached) {
        return cached;
      }
    }

    const result = await analyzeBuild(build);

    // Cache immutable terminal results
    if (result.prowResult !== "PENDING") {
      await cache.set(keys.runResult(build.id), result, TTL.IMMUTABLE);
    }

    return result;
  });

  try {
    const results = await pool(tasks, CONCURRENCY);
    return Response.json({ results });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return Response.json({ error: msg }, { status: 502 });
  }
}
