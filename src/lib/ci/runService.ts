import { getCache } from "@/lib/cache";
import { keys, TTL } from "@/lib/cache/keys";
import { analyzeBuild } from "./analyze";
import type { Build, RunResult } from "./types";

/**
 * True when a run is a complete, final observation of a finished build and so
 * may be cached forever.
 *
 * `prowResult !== "PENDING"` alone is not enough. `analyzeBuild` keeps the
 * build's prow result on an errored run, and reports a run as "analyzed" when
 * only *some* of its junit files failed to download — so a single transient
 * GCS 503 would otherwise pin a truncated or empty result onto a real build
 * until someone force-refreshes. `qeAgentError` is deliberately excluded: QE
 * artifacts are documented as non-fatal and never affect the junit numbers.
 */
export function isCacheableRun(result: RunResult): boolean {
  return (
    result.prowResult !== "PENDING" &&
    result.error === undefined &&
    (result.status === "analyzed" ||
      result.status === "no-artifact" ||
      result.status === "excluded")
  );
}

/** Analyze a build, reading and writing the immutable run-result cache. */
export async function loadRunResult(
  build: Build,
  force = false,
): Promise<RunResult> {
  const cache = getCache();
  const key = keys.runResult(build.id);
  if (!force) {
    const cached = await cache.get<RunResult>(key);
    if (cached) {
      return cached;
    }
  }
  const result = await analyzeBuild(build);
  if (isCacheableRun(result)) {
    await cache.set(key, result, TTL.IMMUTABLE);
  }
  return result;
}
