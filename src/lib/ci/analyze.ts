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

/**
 * Pick one SuiteResult per suite name across the run's junit files.
 *
 * A console run publishes the same suites twice: `junit-playwright.xml` keeps
 * every retry as its own `<testcase>`, while `playwright-standard-junit.xml`
 * has already collapsed them and therefore reports zero flakes. Unioning the
 * two would double every case count, and taking whichever sorts first makes
 * the flake rate depend on a filename. Keep the copy that recorded the most
 * attempts — that is the one still carrying the retry information the flake
 * rate is derived from.
 */
function resolveSuitesAcrossFiles(
  files: { rel: string; suites: SuiteResult[] }[],
): SuiteResult[] {
  const chosen = new Map<string, { suite: SuiteResult; attempts: number }>();
  for (const file of files) {
    for (const suite of file.suites) {
      const attempts = suite.cases.reduce((sum, c) => sum + c.attempts, 0);
      const existing = chosen.get(suite.name);
      if (!existing || attempts > existing.attempts) {
        chosen.set(suite.name, { suite, attempts });
      }
    }
  }
  return [...chosen.values()].map((entry) => entry.suite);
}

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

  const parsedFiles: { rel: string; suites: SuiteResult[] }[] = [];
  const sourcePaths: string[] = [];
  const errors: string[] = [];

  for (const r of results) {
    if (r.status === "rejected") {
      errors.push(String(r.reason));
    } else {
      sourcePaths.push(r.value.rel);
      parsedFiles.push(r.value);
    }
  }

  const allSuites = resolveSuitesAcrossFiles(parsedFiles);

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
