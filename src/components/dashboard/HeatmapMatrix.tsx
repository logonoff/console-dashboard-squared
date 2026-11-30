"use client";

import { Tooltip } from "@patternfly/react-core";
import { isCiStepSuite, isLowSampleSuite } from "@/lib/ci/suiteFilters";
import type { Analysis, SuiteStat } from "@/lib/ci/types";
import { HeatmapCell } from "./HeatmapCell";
import styles from "./heatmap.module.css";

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
  onSelectSuite: (suite: SuiteStat) => void;
}

const MAX_SUITES = 150;

function rateTintClass(rate: number): string {
  if (rate >= 0.25) {
    return styles.rateTintHigh;
  }
  if (rate >= 0.1) {
    return styles.rateTintMed;
  }
  return styles.rateTintLow;
}

function formatDate(iso: string): string {
  if (!iso) {
    return "?";
  }
  const d = new Date(iso);
  return `${(d.getMonth() + 1).toString().padStart(2, "0")}/${d.getDate().toString().padStart(2, "0")}`;
}

export function HeatmapMatrix({
  analysis,
  metric,
  suiteFilter,
  showLowSample,
  showCiOperator,
  onSelectSuite,
}: Props) {
  const { builds, suites } = analysis;

  const visible = suites
    .filter((s) => {
      if (!showLowSample && isLowSampleSuite(s)) {
        return false;
      }
      if (!showCiOperator && isCiStepSuite(s)) {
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
    .slice(0, MAX_SUITES);

  const runCount = builds.length;
  const cssVars = { "--run-count": runCount } as React.CSSProperties;

  return (
    <table
      className={styles.matrix}
      style={cssVars}
      aria-label="Test suite failure matrix"
    >
      {/* Header row */}
      <thead className={styles.matrixSection}>
        <tr className={styles.matrixHeader}>
          <th scope="col" className={styles.headerLabel}>
            Suite / spec
          </th>
          <th scope="col" className={styles.headerRate}>
            Rate (k/n)
          </th>
          {builds.map((b) => (
            <Tooltip
              key={b.id}
              content={`${b.id} — ${b.startedIso} — PR #${b.prNumber ?? "?"}`}
              position="top"
            >
              <th scope="col" className={styles.headerDate}>
                {formatDate(b.startedIso)}
              </th>
            </Tooltip>
          ))}
        </tr>
      </thead>

      {/* Data rows */}
      <tbody className={styles.matrixSection}>
        {visible.map((suite) => {
          const rate = suite[metric];
          const shown =
            metric === "failureRate"
              ? suite.failedIn
              : metric === "flakeRate"
                ? suite.flakedIn
                : suite.failedIn + suite.flakedIn;
          const pct = Math.round(rate * 100);
          return (
            <tr key={suite.name} className={styles.matrixRow}>
              {/* Label */}
              <Tooltip content={suite.name} position="right">
                <th
                  scope="row"
                  className={styles.rowLabel}
                  onClick={() => {
                    onSelectSuite(suite);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      onSelectSuite(suite);
                    }
                  }}
                  tabIndex={0}
                >
                  {basename(suite.name)}
                </th>
              </Tooltip>
              {/* Rate column */}
              <td className={`${styles.rateCell} ${rateTintClass(rate)}`}>
                {pct}% ({shown}/{suite.appearedIn})
              </td>
              {/* Per-run cells */}
              {builds.map((b) => (
                <td key={b.id} className={styles.cellWrap}>
                  <HeatmapCell
                    state={suite.cells[b.id] ?? "nodata"}
                    label={`${basename(suite.name)} — build ${b.id}`}
                    onClick={() => {
                      onSelectSuite(suite);
                    }}
                  />
                </td>
              ))}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
