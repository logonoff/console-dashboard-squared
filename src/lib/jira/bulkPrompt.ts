/**
 * Bulk OCPBUGS triage prompt — covers all suites with unhealthy rate >= 10%.
 * Instructs an LLM to dedup against JIRA and create bugs for new failures.
 * No network calls, no LLM — pure string interpolation.
 */

import { AGGREGATE_BRANCH } from "@/lib/ci/constants";
import { branchToJiraVersion } from "@/lib/ci/devVersion";
import { dptoolsUrl } from "@/lib/ci/links";
import type { Repository } from "@/lib/ci/repository";
import {
  hasQeAgentFix,
  isCiStepSuite,
  isLowSampleSuite,
} from "@/lib/ci/suiteFilters";
import type {
  Analysis,
  DevVersionResult,
  QeAgentSuiteRun,
  SuiteStat,
} from "@/lib/ci/types";
import { JIRA } from "./constants";
import {
  QE_PATCH_INLINE_LIMIT,
  qeFixStepInstructions,
  qeVerificationText,
  renderQePatchFacts,
} from "./qePrompt";
import { jiraVersionVariants } from "./versions";

const UNHEALTHY_THRESHOLD = 0.1;

/**
 * Filter switches mirroring the dashboard ControlBar toggles. Defaults match
 * the dashboard switch defaults: low-sample & healthy suites and ci-operator
 * step results are hidden; no QE-agent restriction.
 */
export interface BulkPromptOptions {
  /** Include suites hidden by default (fewer than 3 runs, failures from a
   * single PR, or healthy). Dashboard switch: "Low-sample & healthy suites". */
  showLowSample?: boolean;
  /** Include ci-operator step graph results. Dashboard switch: "CI step results". */
  showCiSteps?: boolean;
  /** Restrict to suites with a QE-agent fix patch. Dashboard switch:
   * "QE-agent fixes only". */
  qeFixesOnly?: boolean;
}

/**
 * Suites the bulk triage prompt covers: unhealthy rate ≥ 10%, then the
 * dashboard filter switches applied on top. Shared by the prompt generator,
 * the /api/bulk-prompt route, and the BulkTriageModal count.
 */
export function actionableSuites(
  analysis: Analysis,
  options: BulkPromptOptions = {},
): SuiteStat[] {
  return analysis.suites.filter((s) => {
    if (s.unhealthyRate < UNHEALTHY_THRESHOLD) {
      return false;
    }
    if (!options.showLowSample && isLowSampleSuite(s)) {
      return false;
    }
    if (!options.showCiSteps && isCiStepSuite(s)) {
      return false;
    }
    if (options.qeFixesOnly && !hasQeAgentFix(s)) {
      return false;
    }
    return true;
  });
}

function pct(rate: number): number {
  return Math.round(rate * 100);
}

function abbrev(branch: string): string {
  return branch === "main" ? "main" : branch.replace("release-", "");
}

/** Branch version as an integer tuple; non-release names sort last. */
function branchTuple(branch: string): [number, number] {
  const m = /^release-(?<major>\d+)\.(?<minor>\d+)$/.exec(branch);
  return m?.groups
    ? [Number(m.groups.major), Number(m.groups.minor)]
    : [-1, -1];
}

/** A suite's QE-agent runs, empty when the suite has none. */
function qeAgentRuns(suite: SuiteStat): QeAgentSuiteRun[] {
  return suite.qeAgent?.runs ?? [];
}

function escMd(s: string): string {
  return s.replaceAll("|", String.raw`\|`).replaceAll("`", "'");
}

export function generateBulkTriagePrompt(
  analysis: Analysis,
  devVersion: DevVersionResult,
  repo: Repository,
  options: BulkPromptOptions = {},
): string {
  const components = JIRA.components as Record<
    string,
    { id: string; name: string }
  >;
  const component = components[repo.component] ?? {
    id: "0",
    name: repo.component,
  };
  const { job, counts, windowDays, windowStartIso, windowEndIso } = analysis;
  const nowIso = new Date().toISOString();

  const isAggregate = job.branch === AGGREGATE_BRANCH;

  // Version resolution — indeterminate in aggregate mode
  const jiraVer = isAggregate
    ? null
    : (branchToJiraVersion(job.branch, devVersion) ?? null);
  const versionStr =
    jiraVer ?? "⚠️ DETERMINE PER BRANCH (see Branch(es) column)";
  const {
    version: versionFull,
    short: versionShort,
    z: versionZ,
  } = jiraVersionVariants(jiraVer, "⚠️");

  const actionable = actionableSuites(analysis, options);

  /** Actionable suites that have QE-agent patches (even unverified). */
  const qeSuites = actionable.filter((s) => (s.qeAgent?.patchRuns ?? 0) > 0);

  const tableRows = actionable
    .map((s, i) => {
      const branches = s.branches.map(abbrev).join(", ");
      const url = dptoolsUrl({
        searchTerm: s.searchTerm,
        jobName: job.name,
        windowDays,
      });
      const qePatchRuns = qeAgentRuns(s).filter((r) => r.hasPatch);
      const qeCell =
        qePatchRuns.length > 0
          ? `${qePatchRuns.length} patch run(s) (${[
              ...new Set(qePatchRuns.map((run) => qeVerificationText(run))),
            ].join("; ")})`
          : "—";
      return (
        `| ${i + 1} ` +
        `| \`${escMd(s.name)}\` ` +
        `| ${branches} ` +
        `| ${pct(s.unhealthyRate)} ` +
        `| ${pct(s.failureRate)} ` +
        `| ${pct(s.flakeRate)} ` +
        `| ${s.appearedIn} ` +
        `| ${s.failedIn} ` +
        `| ${s.flakedIn} ` +
        `| ${qeCell} ` +
        `| [search](${url}) |`
      );
    })
    .join("\n");

  // Embedded version mapping — no external calls needed
  const mainJiraVer = branchToJiraVersion("main", devVersion);

  interface BranchVersionRow {
    branch: string;
    abbr: string;
    jiraVer: string;
    jiraVerShort: string;
    jiraVerZ: string;
  }
  const branchVersionRows: BranchVersionRow[] = [];
  if (isAggregate) {
    const seen = new Set<string>();
    for (const suite of actionable) {
      for (const branch of suite.branches) {
        if (!seen.has(branch)) {
          seen.add(branch);
          const resolved = branchToJiraVersion(branch, devVersion);
          const variants = jiraVersionVariants(resolved, "⚠️ resolve manually");
          branchVersionRows.push({
            branch,
            abbr: abbrev(branch),
            jiraVer: variants.version,
            jiraVerShort: resolved === null ? "⚠️" : variants.short,
            jiraVerZ: resolved === null ? "⚠️" : variants.z,
          });
        }
      }
    }
    // Integer tuples, not localeCompare: "release-4.9" sorts above
    // "release-4.20" as a string, and the step below this table tells the
    // agent to read the highest-numbered release branch off it.
    branchVersionRows.sort((a, b) => {
      if (a.branch === "main") {
        return -1;
      }
      if (b.branch === "main") {
        return 1;
      }
      const [aMaj, aMin] = branchTuple(a.branch);
      const [bMaj, bMin] = branchTuple(b.branch);
      return bMaj - aMaj || bMin - aMin || b.branch.localeCompare(a.branch);
    });
  }

  const branchVersionTableMd =
    isAggregate && branchVersionRows.length > 0
      ? `\n### Branch → JIRA version mapping\n\n` +
        `Current in-development version: \`${mainJiraVer ?? "⚠️ unknown"}\`\n\n` +
        `| Branch | Abbr | \`versions\` / \`${JIRA.fields.targetVersion}\` | Short | z-stream |\n` +
        `| -- | -- | -- | -- | -- |\n${branchVersionRows
          .map(
            (r) =>
              `| \`${r.branch}\` | ${r.abbr} | \`${r.jiraVer}\` | \`${r.jiraVerShort}\` | \`${r.jiraVerZ}\` |`,
          )
          .join("\n")}\n`
      : "";

  const broadJql =
    `project = OCPBUGS AND component = "${component.name}"` +
    ` AND labels in (ci-watch, automated, ci-watcher) AND created >= -60d ORDER BY created DESC`;

  const narrowJqlResolved = isAggregate
    ? `project = OCPBUGS AND issuetype = Bug AND component = "${component.name}"\n` +
      `  AND text ~ "<suite-basename>"\n` +
      `  AND affectedVersion in ("<JIRA_VER>", "<JIRA_VER_SHORT>", "<JIRA_VER_Z>")\n` +
      `  AND status not in (Closed, "Release Pending") ORDER BY created DESC\n\n` +
      `Substitute <suite-basename> with the filename portion of the suite path (e.g., \`alertmanager.spec.ts\`).\n` +
      `Substitute <JIRA_VER>, <JIRA_VER_SHORT>, <JIRA_VER_Z> from the Branch → JIRA version mapping above,\n` +
      `using the suite's primary branch (see multi-branch naming rule in Decision rules).`
    : `project = OCPBUGS AND issuetype = Bug AND component = "${component.name}"\n` +
      `  AND text ~ "<suite-basename>"\n` +
      `  AND affectedVersion in ("${versionFull}", "${versionShort}", "${versionZ}")\n` +
      `  AND status not in (Closed, "Release Pending") ORDER BY created DESC`;

  // `versions` is a required create field, so it must never serialise as null.
  const createFieldVersion = isAggregate
    ? "<JIRA_VER from mapping above>"
    : (jiraVer ?? "⚠️ SET MANUALLY");

  const additionalFields = JSON.stringify(
    {
      reporter: {
        accountId: "<resolve with atlassianUserInfo — once per session>",
      },
      components: [{ name: component.name }],
      versions: [{ name: createFieldVersion }],
      [JIRA.fields.targetVersion]: [{ name: createFieldVersion }],
      [JIRA.fields.releaseBlocker]: { value: "Rejected" },
      labels: [JIRA.labels.automated, JIRA.labels.ciWatch],
    },
    null,
    2,
  );

  const summaryTemplate = isAggregate
    ? `[ci-watcher]: <primary-branch> - <Suite name> has <Failure %>% failure rate`
    : `[ci-watcher]: ${job.branch} - <Suite name> has <Failure %>% failure rate`;

  const qeSuitesSection =
    qeSuites.length > 0
      ? `\n## QE-agent fix artifacts\n\n` +
        `The Console QE agent produced fix patches for **${qeSuites.length}** of the suites above (row numbers refer to the suite table). ` +
        `Per suite, the first ${QE_PATCH_INLINE_LIMIT} distinct patches are inlined as diffs; further distinct patches are linked only.\n\n${qeSuites
          .map((s) => {
            const row = actionable.indexOf(s) + 1;
            // qeSuites is filtered on patchRuns > 0, so qeAgent is present.
            const patchRuns = qeAgentRuns(s).filter((r) => r.hasPatch);
            return `### Row ${row} — \`${escMd(s.name)}\`\n\n${renderQePatchFacts(
              patchRuns,
              `Fix patches were proposed for this suite in **${patchRuns.length}** run(s) of this window.`,
            )}`;
          })
          .join("\n")}\n`
      : "";
  const hasQe = qeSuites.length > 0;

  // Filter documentation — one row in the Context table, so the agent knows
  // exactly which suites were excluded from scope and why.
  const filterDescriptions = [
    options.showLowSample
      ? "low-sample & healthy suites included"
      : "low-sample & healthy suites hidden (fewer than 3 runs, failures from only one PR, or no failures)",
    options.showCiSteps
      ? "ci-operator step results included"
      : "ci-operator step results hidden",
  ];
  if (options.qeFixesOnly) {
    filterDescriptions.push("restricted to suites with a QE-agent fix patch");
  }

  return `# OCPBUGS bulk triage — ${repo.name} CI watcher

You are triaging **${actionable.length}** ${repo.name} CI test suite(s) with an unhealthy rate ≥ ${UNHEALTHY_THRESHOLD * 100}%${options.qeFixesOnly ? " and a QE-agent fix patch" : ""}.
Use ONLY the data provided. Do not invent root causes or guess at fixes.

## Context (generated ${nowIso})

| Field | Value |
| --- | --- |
| Repo | \`${repo.repo}\` |
| Branch | \`${job.branch}\` |
| Prow job | \`${job.name}\` |
| Window | last ${windowDays} days (${windowStartIso.slice(0, 10)} → ${windowEndIso.slice(0, 10)}) |
| Builds total | ${counts.total} |
| Builds analyzed (SUCCESS/FAILURE with junit) | ${counts.analyzed} |
| Builds excluded (pending/aborted/no artifact) | ${counts.excluded + counts.noArtifact} |
| Target JIRA version | \`${versionStr}\` |
| Suites to process (unhealthy ≥ ${UNHEALTHY_THRESHOLD * 100}%) | **${actionable.length}** of ${analysis.suites.length} total |
| Filters | ${filterDescriptions.join(" · ")} |
${branchVersionTableMd}
## Suite data (sorted by impact, highest unhealthy rate first)

The **QE fix** column lists how many runs produced a QE-agent fix patch for the suite (— when none). Patches may be unverified; see "QE-agent fix artifacts" below for details.

| # | Suite | Branch(es) | Unhealthy % | Failure % | Flake % | Runs | Failed | Flaked | QE fix | dptools |
| -- | -- | -- | -- | -- | -- | -- | -- | -- | -- | -- |
${tableRows || "_(no suites meet the threshold)_"}
${qeSuitesSection}
---

## Decision rules

### Multi-branch naming — primary branch and summary token

Each suite's Branch(es) column may list multiple branches. Apply these rules in order:

1. If \`main\` is in the list → primary branch = \`main\`.
2. Otherwise → primary branch = the highest-numbered release branch (e.g., \`5.0\` beats \`4.18\`; compare as integer tuples).

Use the primary branch as the \`<branch>\` token in the summary and to look up the JIRA version from the mapping above.

### What counts as a match (dedup)

An existing bug **matches** this suite if ALL of:
- Status is **not** Closed or Release Pending.
- The bug's summary or description contains the **exact basename** of the suite path (e.g., \`alertmanager.spec.ts\`).
- The basename is not a different-extension predecessor: \`.cy.ts\`, \`.feature\`, or other suffixes are **not** the same suite as the corresponding \`.spec.ts\`. A bug about \`operator-uninstall.cy.ts\` does **not** match \`operator-uninstall.spec.ts\`.

### Closed-bug policy

A closed bug for the same suite does **not** suppress creation — the suite is failing again. Create a new bug.

---

## Processing instructions

### Step 1 — broad supplementary search (run once)

Run this JQL against \`${JIRA.siteUrl}\` before processing suites. Use the results as a quick cross-reference during Step 2 — it is not the authoritative dedup signal.

\`\`\`jql
${broadJql}
\`\`\`

---

### Step 2 — per-suite narrow searches (no writes yet)

For every row in the suite table, run the narrow check and record whether a match was found:

\`\`\`jql
${narrowJqlResolved}
\`\`\`

Also note any hits from the Step 1 results that match the suite basename.

Record for each suite: match found (yes/no), issue key if yes, proposed action.

---

### Step 3 — present plan and wait for explicit user approval

After completing all searches, present this table:

| # | Suite | Primary branch | JIRA version | Proposed action | Existing issue |
| -- | -- | -- | -- | -- | -- |
| … | … | … | … | Create new bug _or_ Add comment | \`OCPBUGS-XXXXX\` or — |

**Do not create any bugs or post any comments until the user explicitly approves.**
If they request changes, update the table and seek approval again.

---

### Step 4 — execute approved actions, in table order

#### 4a. Existing bug found — add a comment

Use \`addCommentToJiraIssue\` with cloudId \`${JIRA.cloudId}\`:

> _CI watcher update — ${nowIso.slice(0, 10)}: unhealthy \`<Unhealthy %>\`%, failure \`<Failure %>\`%, flake \`<Flake %>\`% over \`<Runs>\` runs in the last ${windowDays} days. [dptools search](<url>)_

Do **not** create a new bug for this suite.

#### 4b. No existing bug — create a new bug

Use \`createJiraIssue\` with these arguments:

- **cloudId**: \`${JIRA.cloudId}\`
- **projectKey**: \`${JIRA.project.key}\`
- **issueTypeName**: \`Bug\`
- **summary**: \`${summaryTemplate}\`
  - If the full summary exceeds 120 chars, use only the filename portion of the suite name (e.g., \`alertmanager.spec.ts\`).
- **contentFormat**: \`markdown\`
- **description**: the suite's row data from the table above, plus its dptools link, in plain markdown. State only what the CI data shows; do not editorialise.
- **additional_fields**:

\`\`\`json
${additionalFields}
\`\`\`

**Field notes:**
- \`${JIRA.fields.targetVersion}\` = **Target Version** — must equal \`versions\`.
- \`${JIRA.fields.releaseBlocker}\` = **Release Blocker** — always \`{ "value": "Rejected" }\`.
- Do not set priority, sprint, assignee, or fix version.

---

${
  hasQe
    ? `### Step 5 — QE-agent fix proposals (suites with QE-agent patches only)

For each suite in the "QE-agent fix artifacts" section, in suite-table order:

${qeFixStepInstructions()}

---

`
    : ""
}### Step ${hasQe ? 6 : 5} — final report

After all actions are complete, output this table:

| # | Suite | Primary branch | JIRA version | Action taken | Issue key |${hasQe ? " Fix PR |" : ""} Notes |
| -- | -- | -- | -- | -- | -- |${hasQe ? " -- |" : ""} -- |
| … | … | … | … | Created / Commented / Skipped | \`OCPBUGS-XXXXX\` or — |${hasQe ? ' <PR URL> or "not approved / not requested" |' : ""} … |

---

## Constraints (enforce for every suite)

- Process suites in table order (row 1 first).
- **Never write to JIRA without explicit user approval (Step 3).**${hasQe ? "\n- **Never open a PR without explicit user approval (Step 5).**\n- Do not present QE-agent patches as verified fixes — always state their verification status." : ""}
- Do not link to unrelated issues.
- Do not assert root causes.
- Do not file more than one bug per suite.
- Do not create bugs for suites not in the table above.
- Set versions by \`{"name": …}\`, not by id — names are stable across JIRA projects.
`;
}
