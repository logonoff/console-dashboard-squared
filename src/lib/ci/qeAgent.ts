/**
 * QE-agent artifact discovery and parsing — openshift/console only.
 *
 * The Console QE agent runs inside e2e prow jobs and writes artifacts under
 * a fixed directory inside the run's GCS prefix:
 *
 *   {runPrefix}artifacts/{test-step}/openshift-console-qe-agent/artifacts/
 *
 * The test-step segment varies by job (e2e-gcp-console, e2e-cypress, …), so
 * discovery matches on the `openshift-console-qe-agent/artifacts/` marker
 * anywhere in the path — the same "no path assumptions" philosophy as
 * JUNIT_RE. The recursive listing analyzed builds already fetch is reused;
 * no extra listing calls are issued.
 *
 * Key artifacts (filenames are fixed by the agent):
 *   console-flake-result.json  — machine-readable manifest (this module's source of truth)
 *   console-flake-analysis.md  — human-readable analysis
 *   console-flake-fix.patch    — proposed fix diff (may be absent or unverified)
 *   console-flake-evidence/    — screenshots, verification.json, baselines
 *
 * The manifest's `spec` values equal junit `<testsuite name>` values
 * (playwright spec paths), so suite joining is a direct string match.
 */

import { gcsGetText } from "./gcs";
import { errorMessage } from "./params";
import type { QeAgentResultFields, QeAgentRunArtifacts } from "./types";

/** Directory marker for console QE-agent artifacts within a run listing. */
export const QE_AGENT_DIR_MARKER = "openshift-console-qe-agent/artifacts/";

const MANIFEST_FILENAME = "console-flake-result.json";
const ANALYSIS_FILENAME = "console-flake-analysis.md";
const EVIDENCE_DIRNAME = "console-flake-evidence";

/**
 * Directory of a manifest path. Only ever called on a path that matched
 * QE_AGENT_DIR_MARKER, so it always contains a separator.
 */
function dirname(p: string): string {
  return p.slice(0, p.lastIndexOf("/"));
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}

/**
 * Find the manifest object path in a run's full recursive listing.
 * Returns the lexicographically first match when several test steps
 * produced artifacts (not observed in practice) for determinism.
 * Returns null when the run has no QE-agent artifacts.
 */
export function findQeAgentManifestPath(names: string[]): string | null {
  const matches = names.filter((n) =>
    n.endsWith(`${QE_AGENT_DIR_MARKER}${MANIFEST_FILENAME}`),
  );
  const sorted = matches.toSorted();
  return sorted.length > 0 ? sorted[0] : null;
}

/**
 * Parse console-flake-result.json defensively. Unknown shapes degrade to
 * empty arrays / nulls rather than throwing — the manifest is written by an
 * external agent and its schema may evolve.
 */
export function parseQeAgentResult(json: unknown): QeAgentResultFields {
  const obj =
    json && typeof json === "object" ? (json as Record<string, unknown>) : {};

  const classification = Array.isArray(obj.classification)
    ? obj.classification.flatMap((c): QeAgentResultFields["classification"] => {
        if (!c || typeof c !== "object") {
          return [];
        }
        const e = c as Record<string, unknown>;
        const spec = str(e.spec);
        if (!spec) {
          return [];
        } // cannot be joined onto a suite
        return [
          {
            classification: str(e.classification) ?? "unknown",
            name: str(e.name) ?? "(unnamed)",
            observedFlaky: e.observed_flaky === true,
            project: str(e.project),
            spec,
          },
        ];
      })
    : [];

  const targets = Array.isArray(obj.targets)
    ? obj.targets.flatMap((t): QeAgentResultFields["targets"] => {
        if (!t || typeof t !== "object") {
          return [];
        }
        const e = t as Record<string, unknown>;
        const spec = str(e.spec);
        if (!spec) {
          return [];
        }
        return [
          { name: str(e.name) ?? "(unnamed)", project: str(e.project), spec },
        ];
      })
    : [];

  return {
    classification,
    targets,
    patchFile: str(obj.patch),
    verificationStatus: str(obj.verification_status),
    verifiedRuns:
      typeof obj.verified_runs === "number" ? obj.verified_runs : null,
    reason: str(obj.reason),
    testedCommit: str(obj.tested_commit),
    historyStatus: str(obj.history_status),
    schemaVersion:
      typeof obj.schema_version === "number" ? obj.schema_version : null,
    jobName: str(obj.job_name),
  };
}

/**
 * Fetch QE-agent artifacts for a run, given its full recursive listing
 * (full object names, as yielded by gcsListAll).
 *
 * Returns null when the listing shows no QE-agent manifest — the common case,
 * costing zero extra requests. Otherwise downloads the manifest plus the
 * patch and analysis markdown referenced by it (each a few KB).
 *
 * Throws when the manifest is present but cannot be downloaded or parsed —
 * callers treat this as non-fatal (qeAgentError on RunResult).
 */
export async function fetchQeAgentArtifacts(
  listingNames: string[],
): Promise<QeAgentRunArtifacts | null> {
  const manifestPath = findQeAgentManifestPath(listingNames);
  if (!manifestPath) {
    return null;
  }

  const manifestText = await gcsGetText(manifestPath);
  if (manifestText === null) {
    return null;
  }

  let json: unknown;
  try {
    json = JSON.parse(manifestText);
  } catch (err) {
    // JSON.parse only ever throws SyntaxError, so errorMessage's non-Error
    // arm is covered by its own tests rather than duplicated here.
    throw new Error(
      `Invalid QE-agent manifest JSON at ${manifestPath}: ${errorMessage(err)}`,
      { cause: err },
    );
  }

  const fields = parseQeAgentResult(json);
  const dir = dirname(manifestPath);
  const join = (name: string) => `${dir}/${name}`;

  // Presence is checked against the in-hand listing to avoid 404 round-trips.
  const analysisPath = listingNames.includes(join(ANALYSIS_FILENAME))
    ? join(ANALYSIS_FILENAME)
    : null;
  const patchPath =
    fields.patchFile && listingNames.includes(join(fields.patchFile))
      ? join(fields.patchFile)
      : null;
  const evidenceDirPath = listingNames.some((n) =>
    n.startsWith(`${dir}/${EVIDENCE_DIRNAME}/`),
  )
    ? `${dir}/${EVIDENCE_DIRNAME}/`
    : null;

  const [analysisMd, patchContent] = await Promise.all([
    analysisPath ? gcsGetText(analysisPath) : null,
    patchPath ? gcsGetText(patchPath) : null,
  ]);

  return {
    manifestPath,
    analysisPath,
    patchPath,
    evidenceDirPath,
    ...fields,
    analysisMd: analysisMd ?? null,
    patchContent: patchContent ?? null,
  };
}
