/**
 * Analyze a single build: discover junit paths, download and parse them,
 * return a RunResult. Immutable results are cached by build ID.
 *
 * QE-agent artifacts (console repo only) are discovered from the same
 * recursive listing and fetched non-fatally — a QE-agent failure never
 * marks the run as errored.
 */

import { junitPathsFromListing, listRunObjects } from "./artifacts";
import { gcsGetText } from "./gcs";
import { parseJunit } from "./junit";
import { fetchQeAgentArtifacts } from "./qeAgent";
import type {
  Build,
  QeAgentRunArtifacts,
  RunResult,
  SuiteResult,
} from "./types";

export async function analyzeBuild(build: Build): Promise<RunResult> {
  const base: Pick<RunResult, "buildId" | "startedIso" | "prowResult"> = {
    buildId: build.id,
    startedIso: build.startedIso,
    prowResult: build.result,
  };

  // Exclude non-terminal builds from analysis
  if (
    build.result === "PENDING" ||
    build.result === "ABORTED" ||
    build.result === "ERROR"
  ) {
    return { ...base, status: "excluded", sourcePaths: [], suites: [] };
  }

  let names: string[];
  try {
    names = await listRunObjects(build.objectPrefix);
  } catch (err) {
    return {
      ...base,
      status: "error",
      sourcePaths: [],
      suites: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }

  const pfx = build.objectPrefix.endsWith("/")
    ? build.objectPrefix
    : `${build.objectPrefix}/`;
  const paths = junitPathsFromListing(names, pfx);

  // QE-agent artifacts — non-fatal. Returns null (no extra requests) for the
  // common case of a run without them, including all non-console repos.
  let qeAgent: QeAgentRunArtifacts | undefined;
  let qeAgentError: string | undefined;
  try {
    qeAgent = (await fetchQeAgentArtifacts(names)) ?? undefined;
  } catch (err) {
    qeAgentError = err instanceof Error ? err.message : String(err);
  }
  const qeFields = {
    ...(qeAgent ? { qeAgent } : {}),
    ...(qeAgentError ? { qeAgentError } : {}),
  };

  if (paths.length === 0) {
    return {
      ...base,
      status: "no-artifact",
      sourcePaths: [],
      suites: [],
      ...qeFields,
    };
  }

  // Download and parse all matching files concurrently
  const results = await Promise.allSettled(
    paths.map(async (rel) => {
      const xml = await gcsGetText(`${pfx}${rel}`);
      if (!xml) {
        return { rel, suites: [] as SuiteResult[] };
      }
      const { suites } = parseJunit(xml);
      return { rel, suites };
    }),
  );

  // Merge suites across files, keyed by (objectPath, suiteName)
  const allSuites: SuiteResult[] = [];
  const sourcePaths: string[] = [];
  const errors: string[] = [];

  for (const r of results) {
    if (r.status === "rejected") {
      errors.push(String(r.reason));
    } else {
      sourcePaths.push(r.value.rel);
      allSuites.push(...r.value.suites);
    }
  }

  if (allSuites.length === 0 && errors.length > 0) {
    return {
      ...base,
      status: "error",
      sourcePaths,
      suites: [],
      error: errors.join("; "),
      ...qeFields,
    };
  }

  return {
    ...base,
    status: "analyzed",
    sourcePaths,
    suites: allSuites,
    ...(errors.length > 0 ? { error: errors.join("; ") } : {}),
    ...qeFields,
  };
}
