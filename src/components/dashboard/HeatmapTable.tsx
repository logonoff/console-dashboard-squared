"use client";

import { Severity, SeverityType } from "@patternfly/react-component-groups";
import { Button, Label, Tooltip } from "@patternfly/react-core";
import { RhUiExternalLinkIcon } from "@patternfly/react-icons";
import {
  InnerScrollContainer,
  OuterScrollContainer,
  Table,
  Tbody,
  Td,
  Th,
  Thead,
  Tr,
} from "@patternfly/react-table";
import { useState } from "react";
import { dptoolsUrl } from "@/lib/ci/links";
import {
  hasQeAgentFix,
  isCiStepSuite,
  isLowSampleSuite,
} from "@/lib/ci/suiteFilters";
import type { Analysis, QeAgentSuiteInfo, SuiteStat } from "@/lib/ci/types";

/** Last path segment of a spec path; split() always yields at least one. */
function basename(name: string): string {
  const segments = name.split("/");
  // oxlint-disable-next-line unicorn/prefer-at -- .at() widens to string | undefined, adding a fallback branch split() can never reach
  return segments[segments.length - 1];
}

interface Props {
  analysis: Analysis;
  metric: "unhealthyRate" | "failureRate" | "flakeRate";
  suiteFilter: string;
  showLowSample: boolean;
  showCiOperator: boolean;
  /** Filter to suites with a QE-agent fix patch (console repo only) */
  onlyQeAgentFixes: boolean;
  onSelectSuite: (suite: SuiteStat) => void;
}

type SortCol = "name" | "rate" | "runs" | "failed" | "flaked" | "prs";

function abbreviateBranch(branch: string): string {
  return branch === "main" ? "main" : branch.replace("release-", "");
}

function rateToSeverity(rate: number): SeverityType {
  if (rate === 0) {
    return SeverityType.none;
  }
  if (rate <= 0.1) {
    return SeverityType.minor;
  }
  if (rate <= 0.25) {
    return SeverityType.moderate;
  }
  if (rate <= 0.5) {
    return SeverityType.important;
  }
  return SeverityType.critical;
}

function rateToLabel(rate: number): string {
  const pct = Math.round(rate * 100);
  if (pct === 0) {
    return "Healthy";
  }
  if (pct <= 10) {
    return "Low flakiness";
  }
  if (pct <= 25) {
    return "Moderate";
  }
  if (pct <= 50) {
    return "High";
  }
  return "Critical";
}

/**
 * Two-tier QE-agent badge — "Fix proposed" (green) when a patch targets the
 * suite in ≥1 run, "QE-analyzed" (blue) when the agent analyzed it without
 * proposing a fix for it. Null when the suite has no QE-agent data.
 */
function QeAgentBadge({ qe }: { qe: QeAgentSuiteInfo }) {
  if (qe.patchRuns > 0) {
    const statuses = [
      ...new Set(
        qe.runs
          .filter((r) => r.hasPatch)
          .map((r) => r.verificationStatus ?? "unknown")
          .filter((s) => s.length > 0),
      ),
    ].join(", ");
    return (
      <Tooltip
        content={`QE agent proposed a fix patch in ${qe.patchRuns} run(s) — verification: ${statuses || "unknown"}`}
        position="top"
      >
        <Label color="green" isCompact>
          Fix proposed
        </Label>
      </Tooltip>
    );
  }
  return (
    <Tooltip
      content={`QE agent analyzed this suite in ${qe.analyzedIn} run(s) — no fix proposed for it`}
      position="top"
    >
      <Label color="blue" isCompact>
        QE-analyzed
      </Label>
    </Tooltip>
  );
}

/** Sortable column indices, in the order the header renders them. */
const SORT_COLUMNS = {
  0: "name",
  2: "rate",
  4: "runs",
  5: "failed",
  6: "flaked",
  7: "prs",
} as const satisfies Record<number, SortCol>;

type SortIndex = keyof typeof SORT_COLUMNS;

export function HeatmapTable({
  analysis,
  metric,
  suiteFilter,
  showLowSample,
  showCiOperator,
  onlyQeAgentFixes,
  onSelectSuite,
}: Props) {
  // Narrower than ISortBy: both fields are always set here, so neither needs
  // a fallback at the point of use.
  const [sortBy, setSortBy] = useState<{
    index: SortIndex;
    direction: "asc" | "desc";
  }>({ index: 2, direction: "desc" });

  const getRate = (s: SuiteStat) => s[metric];

  const sortCol: SortCol = SORT_COLUMNS[sortBy.index];
  const sortDir = sortBy.direction;

  const rows = analysis.suites
    .filter((s) => {
      if (!showLowSample && isLowSampleSuite(s)) {
        return false;
      }
      if (!showCiOperator && isCiStepSuite(s)) {
        return false;
      }
      if (onlyQeAgentFixes && !hasQeAgentFix(s)) {
        return false;
      }
      if (
        suiteFilter &&
        !s.name.toLowerCase().includes(suiteFilter.toLowerCase())
      ) {
        return false;
      }
      return true;
    })
    .toSorted((a, b) => {
      let diff = 0;
      if (sortCol === "name") {
        diff = a.name.localeCompare(b.name);
      } else if (sortCol === "rate") {
        diff = getRate(a) - getRate(b);
      } else if (sortCol === "runs") {
        diff = a.appearedIn - b.appearedIn;
      } else if (sortCol === "failed") {
        diff = a.failedIn - b.failedIn;
      } else if (sortCol === "flaked") {
        diff = a.flakedIn - b.flakedIn;
      } else {
        diff = a.distinctPRs - b.distinctPRs;
      }
      return sortDir === "asc" ? diff : -diff;
    });

  function onSort(_: React.MouseEvent, colIdx: number, dir: "asc" | "desc") {
    // PatternFly types colIdx as number; only the six mapped headers carry a
    // sort control, so the cast narrows to the indices that can arrive.
    setSortBy({ index: colIdx as SortIndex, direction: dir });
  }

  const metricLabel =
    metric === "failureRate"
      ? "Failure rate"
      : metric === "flakeRate"
        ? "Flake rate"
        : "Unhealthy rate";

  const metricTooltip =
    metric === "failureRate"
      ? "Share of runs with at least one hard test failure (final outcome after retries), out of runs where the suite ran."
      : metric === "flakeRate"
        ? "Share of runs with no hard failure but at least one case that failed then passed on retry, out of runs where the suite ran."
        : "(Failed + Flaked) / Runs — the default health signal. Hard-failure-only rates look nearly all-green on builds prow marked FAILURE due to flakes alone.";

  return (
    <OuterScrollContainer>
      <InnerScrollContainer>
        <Table
          aria-label="Test suite failure table"
          variant="compact"
          borders={false}
          isStickyHeader
        >
          <Thead noWrap>
            <Tr>
              <Th
                sort={{ sortBy, onSort, columnIndex: 0 }}
                width={35}
                info={{
                  tooltip:
                    "Playwright spec path, Go package, or Mocha/Cypress describe block.",
                }}
              >
                Suite / spec
              </Th>
              <Th
                width={10}
                info={{
                  tooltip:
                    "Release branches where this suite appeared during the selected window.",
                }}
              >
                Branch
              </Th>
              <Th
                sort={{ sortBy, onSort, columnIndex: 2 }}
                width={15}
                info={{ tooltip: metricTooltip }}
              >
                {metricLabel}
              </Th>
              <Th
                width={10}
                info={{
                  tooltip:
                    "Severity bucket derived from the rate in this row: Healthy (0%), Low (<=10%), Moderate (<=25%), High (<=50%), Critical (>50%).",
                }}
              >
                Status
              </Th>
              <Th
                sort={{ sortBy, onSort, columnIndex: 4 }}
                width={10}
                info={{
                  tooltip:
                    "Analyzed runs where the suite ran (>=1 non-skipped case). All-skipped appearances and PENDING/ABORTED/ERROR runs are excluded.",
                }}
              >
                Runs
              </Th>
              <Th
                sort={{ sortBy, onSort, columnIndex: 5 }}
                width={10}
                info={{
                  tooltip:
                    "Runs, out of the count in Runs, with >=1 case whose final outcome was a hard failure.",
                }}
              >
                Failed
              </Th>
              <Th
                sort={{ sortBy, onSort, columnIndex: 6 }}
                width={10}
                info={{
                  tooltip:
                    "Runs, out of the count in Runs, with no hard failure but >=1 case that failed on an earlier attempt and passed on retry.",
                }}
              >
                Flaked
              </Th>
              <Th
                sort={{ sortBy, onSort, columnIndex: 7 }}
                width={10}
                info={{
                  tooltip:
                    "Distinct PRs where this suite was unhealthy (failed or flaked), out of distinct PRs where it ran at all. Low relative to the total suggests the failure tracks a specific PR rather than being a general flake.",
                }}
              >
                PRs affected
              </Th>
              <Th
                width={10}
                info={{
                  tooltip:
                    "Opens a dptools search scoped to this suite's search term, job, and time window.",
                }}
              >
                Search
              </Th>
            </Tr>
          </Thead>
          <Tbody>
            {rows.map((suite) => {
              const rate = getRate(suite);
              const pct = Math.round(rate * 100);
              const searchUrl = dptoolsUrl({
                searchTerm: suite.searchTerm,
                jobName: analysis.job.name,
                windowDays: analysis.windowDays,
              });
              return (
                <Tr
                  key={suite.name}
                  isClickable
                  onRowClick={() => {
                    onSelectSuite(suite);
                  }}
                >
                  <Td dataLabel="Suite / spec" modifier="truncate" width={35}>
                    <Button
                      variant="link"
                      isInline
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectSuite(suite);
                      }}
                    >
                      {basename(suite.name)}
                    </Button>
                    {suite.qeAgent && (
                      <span style={{ marginLeft: 6 }}>
                        <QeAgentBadge qe={suite.qeAgent} />
                      </span>
                    )}
                    {suite.name.includes("/") && (
                      <span
                        style={{
                          display: "block",
                          fontSize: 11,
                          color: "var(--pf-t--global--text--color--subtle)",
                          whiteSpace: "nowrap",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                        }}
                      >
                        {suite.name}
                      </span>
                    )}
                  </Td>
                  <Td dataLabel="Branch" modifier="nowrap">
                    <span
                      style={{
                        fontSize: 12,
                        color: "var(--pf-t--global--text--color--subtle)",
                      }}
                    >
                      {suite.branches.map(abbreviateBranch).join(", ")}
                    </span>
                  </Td>
                  <Td dataLabel={metricLabel} modifier="nowrap">
                    {pct}%{" "}
                    <span
                      style={{
                        color: "var(--pf-t--global--text--color--subtle)",
                        fontSize: 11,
                      }}
                    >
                      ({suite.failedIn + suite.flakedIn}/{suite.appearedIn})
                    </span>
                  </Td>
                  <Td dataLabel="Status">
                    <Severity
                      severity={rateToSeverity(rate)}
                      label={rateToLabel(rate)}
                    />
                  </Td>
                  <Td dataLabel="Runs">{suite.appearedIn}</Td>
                  <Td dataLabel="Failed">{suite.failedIn}</Td>
                  <Td dataLabel="Flaked">{suite.flakedIn}</Td>
                  <Td dataLabel="PRs affected" modifier="nowrap">
                    {suite.totalPRs > 0 ? (
                      <>
                        {suite.distinctPRs}
                        <span
                          style={{
                            color: "var(--pf-t--global--text--color--subtle)",
                            fontSize: 11,
                          }}
                        >
                          {" "}
                          / {suite.totalPRs}
                        </span>
                      </>
                    ) : (
                      <span
                        style={{
                          color: "var(--pf-t--global--text--color--subtle)",
                        }}
                      >
                        —
                      </span>
                    )}
                  </Td>
                  <Td dataLabel="Search">
                    <Button
                      component="a"
                      href={searchUrl}
                      target="_blank"
                      rel="noreferrer"
                      variant="link"
                      isInline
                      icon={<RhUiExternalLinkIcon />}
                      iconPosition="end"
                      onClick={(e) => {
                        e.stopPropagation();
                      }}
                    >
                      dptools
                    </Button>
                  </Td>
                </Tr>
              );
            })}
          </Tbody>
        </Table>
      </InnerScrollContainer>
    </OuterScrollContainer>
  );
}
