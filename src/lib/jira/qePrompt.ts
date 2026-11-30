/**
 * Shared QE-agent prompt rendering — used by both the single-suite and the
 * bulk triage prompts.
 *
 * Aggregates a suite's QE-agent patch runs into markdown: deduplicated by
 * patch content, newest first, the first `inlineLimit` distinct patches
 * rendered inline as diffs, the remainder as GCS links.
 *
 * No network calls, no LLM — pure string interpolation.
 */

import { gcsObjectUrl } from "@/lib/ci/links";
import type { QeAgentSuiteRun } from "@/lib/ci/types";

export const QE_PATCH_INLINE_LIMIT = 3;

/** A distinct patch (by content) and the newest-first runs that carried it. */
export interface QePatchGroup {
  /** Raw patch text; null when the patch file could not be downloaded */
  content: string | null;
  runs: QeAgentSuiteRun[];
}

/**
 * Group a suite's patch runs by patch content, newest first.
 * Identical patches produced across several runs collapse into one group.
 * Runs whose patch content is unavailable are never merged with others.
 */
export function groupQePatches(runs: QeAgentSuiteRun[]): QePatchGroup[] {
  const groups: QePatchGroup[] = [];
  const byContent = new Map<string, QePatchGroup>();
  for (const run of runs) {
    // Runs arrive newest-first from aggregation — append preserves that order.
    if (run.patchContent !== null) {
      const existing = byContent.get(run.patchContent);
      if (existing) {
        existing.runs.push(run);
        continue;
      }
      const group: QePatchGroup = { content: run.patchContent, runs: [run] };
      byContent.set(run.patchContent, group);
      groups.push(group);
    } else {
      groups.push({ content: null, runs: [run] });
    }
  }
  return groups;
}

/** Compact human-readable verification text for one run. */
export function qeVerificationText(run: QeAgentSuiteRun): string {
  const status = run.verificationStatus ?? "unknown";
  const parts: string[] = [status];
  if (run.reason) {
    parts.push(`reason: ${run.reason}`);
  }
  if (run.verifiedRuns !== null && run.verifiedRuns > 0) {
    parts.push(
      `${run.verifiedRuns} verified run${run.verifiedRuns !== 1 ? "s" : ""}`,
    );
  }
  return parts.join(" — ");
}

function buildIds(runs: QeAgentSuiteRun[]): string {
  return runs.map((r) => `\`${r.buildId}\``).join(", ");
}

/**
 * Render the QE-agent patch facts for one suite as markdown (no heading —
 * callers provide section structure). `intro` describes the suite context.
 */
export function renderQePatchFacts(
  patchRuns: QeAgentSuiteRun[],
  intro: string,
): string {
  const groups = groupQePatches(patchRuns);

  const runRows = patchRuns
    .map((r) => {
      const pr = r.prNumber !== null ? `#${r.prNumber}` : "—";
      const date = r.startedIso.slice(0, 10);
      return `| \`${r.buildId}\` | ${date} | ${pr} | ${qeVerificationText(r)} | yes |`;
    })
    .join("\n");

  const sections: string[] = [
    intro,
    "",
    "Patches are **proposals** — a patch may be unverified. Treat it as a starting point, not a proven fix.",
    "",
    "| Build | Date | PR | Verification | Fix for this suite |",
    "| -- | -- | -- | -- | -- |",
    runRows,
    "",
  ];

  // Counts patches actually inlined, not groups visited: a group whose patch
  // failed to download is not a patch, and letting it consume a slot would
  // push a real diff out to a link while claiming the limit was reached.
  let inlined = 0;

  for (const [i, group] of groups.entries()) {
    const [newest] = group.runs;
    const label =
      `#### Patch ${i + 1} — seen in ${group.runs.length} run${group.runs.length !== 1 ? "s" : ""}` +
      ` (newest build \`${newest.buildId}\`, ${newest.startedIso.slice(0, 10)})`;

    const statuses = [...new Set(group.runs.map(qeVerificationText))].join(
      "; ",
    );
    const commits = [
      ...new Set(
        group.runs
          .map((r) => r.testedCommit)
          .filter((c): c is string => c !== null),
      ),
    ];

    const meta = [
      `- Verification: ${statuses}`,
      ...(commits.length > 0
        ? [
            `- Tested commit${commits.length !== 1 ? "s" : ""}: ${commits.map((c) => `\`${c}\``).join(", ")}`,
          ]
        : []),
      `- Builds: ${buildIds(group.runs)}`,
    ].join("\n");

    if (group.content !== null && inlined < QE_PATCH_INLINE_LIMIT) {
      inlined += 1;
      sections.push(label, "", meta, "", "````diff", group.content, "````", "");
    } else if (group.content === null) {
      const link = newest.patchPath
        ? gcsObjectUrl(newest.patchPath)
        : "(patch file not found in this run's artifacts)";
      sections.push(
        label,
        "",
        meta,
        "",
        `- Patch content unavailable — download: ${link}`,
        "",
      );
    } else {
      const link = newest.patchPath
        ? gcsObjectUrl(newest.patchPath)
        : "(patch file not found in this run's artifacts)";
      sections.push(
        label,
        "",
        meta,
        "",
        `- Not inlined (inline limit of ${QE_PATCH_INLINE_LIMIT} reached) — download: ${link}`,
        "",
      );
    }
  }

  return sections.join("\n");
}

/**
 * The ask-approval + PR instruction block shared by both prompts.
 * `subject` describes what the patches fix (suite name(s)).
 */
export function qeFixStepInstructions(): string {
  return [
    "1. Ask the user whether you should aggregate the results from the artifacts provided, suggest a fix, and automatically open a PR. Present the patch(es), their verification status, and the runs they came from. **Do not proceed without explicit user approval.**",
    "2. If the user approves: reconcile the patch(es) into one coherent change — they may overlap or conflict, and the newest usually supersedes older ones — and suggest the fix.",
    "3. Open a new pull request against the **`main`** branch of `openshift/console` (never push to the source PR's branch):",
    "   - Apply the aggregated fix.",
    "   - Reference the OCPBUGS issue and the failing runs in the PR description.",
    '   - State the patch verification status explicitly (e.g. "unverified") and note that the fix originated from QE-agent artifacts.',
  ].join("\n");
}
