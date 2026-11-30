// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { dptoolsUrl } from "@/lib/ci/links";
import type {
  Analysis,
  QeAgentSuiteInfo,
  QeAgentSuiteRun,
  SuiteStat,
} from "@/lib/ci/types";
import { analysis as analysisFixture, suiteStat } from "@/testing/fixtures";
import {
  click,
  flush,
  query,
  queryAll,
  render,
  text,
  unmountAll,
} from "@/testing/render";
import { HeatmapTable } from "./HeatmapTable";

afterEach(() => {
  vi.useRealTimers();
  unmountAll();
});

type Props = Parameters<typeof HeatmapTable>[0];

const stat = (
  name: string,
  appearedIn: number,
  failedIn: number,
  flakedIn: number,
  overrides: Partial<SuiteStat> = {},
): SuiteStat =>
  suiteStat({
    name,
    searchTerm: name,
    appearedIn,
    failedIn,
    flakedIn,
    distinctPRs: 3,
    totalPRs: 6,
    ...overrides,
  });

const qeRun = (overrides: Partial<QeAgentSuiteRun> = {}): QeAgentSuiteRun => ({
  buildId: "2097545731324776448",
  startedIso: "2026-11-24T10:00:00.000Z",
  spyglassUrl: "https://prow.ci.openshift.org/view/gs/x",
  prNumber: 17_149,
  classifications: [],
  hasPatch: true,
  verificationStatus: "verified",
  verifiedRuns: 2,
  reason: null,
  testedCommit: null,
  manifestPath: "a/console-flake-result.json",
  analysisPath: null,
  patchPath: null,
  evidenceDirPath: null,
  patchContent: null,
  ...overrides,
});

const qeInfo = (
  overrides: Partial<QeAgentSuiteInfo> = {},
): QeAgentSuiteInfo => ({
  analyzedIn: 1,
  patchRuns: 1,
  runs: [qeRun()],
  ...overrides,
});

function renderTable(suites: SuiteStat[], overrides: Partial<Props> = {}) {
  const onSelectSuite = vi.fn<(s: SuiteStat) => void>();
  const data: Analysis = analysisFixture({ suites });
  const props: Props = {
    analysis: data,
    metric: "unhealthyRate",
    suiteFilter: "",
    showLowSample: false,
    showCiOperator: false,
    onlyQeAgentFixes: false,
    onSelectSuite,
    ...overrides,
  };
  const result = render(
    <HeatmapTable
      analysis={props.analysis}
      metric={props.metric}
      suiteFilter={props.suiteFilter}
      showLowSample={props.showLowSample}
      showCiOperator={props.showCiOperator}
      onlyQeAgentFixes={props.onlyQeAgentFixes}
      onSelectSuite={props.onSelectSuite}
    />,
  );
  return { ...result, onSelectSuite, props, data };
}

/** Primary suite label of every rendered row, top to bottom. */
function rows(): HTMLElement[] {
  return queryAll("tbody tr");
}

function rowAt(index: number): HTMLElement {
  return rows()[index];
}

function cells(row: HTMLElement): HTMLElement[] {
  return queryAll("td", row);
}

function cellText(rowIndex: number, cellIndex: number): string {
  return text(cells(rowAt(rowIndex))[cellIndex]);
}

function rowNames(): string[] {
  return rows().map((row) =>
    text(row.querySelector("button.pf-v6-c-button") ?? row),
  );
}

function headerButton(label: string): HTMLElement {
  const headers = queryAll("thead button.pf-v6-c-table__button");
  const match = headers.find((element) => text(element) === label);
  if (!match) {
    throw new Error(`No sortable column header ${JSON.stringify(label)}`);
  }
  return match;
}

function preventNavigation(event: Event): void {
  event.preventDefault();
}

/** Click an anchor without letting jsdom attempt a real navigation. */
function clickLink(element: Element): void {
  document.addEventListener("click", preventNavigation);
  try {
    click(element);
  } finally {
    document.removeEventListener("click", preventNavigation);
  }
}

function tooltipText(): string {
  return text(query(".pf-v6-c-tooltip__content"));
}

/** Hover a tooltip trigger and run out the 300 ms entry delay. */
function hover(element: Element): void {
  flush(() => {
    element.dispatchEvent(new MouseEvent("mouseenter"));
  });
  flush(() => {
    vi.advanceTimersByTime(500);
  });
}

describe("suite table sorting", () => {
  const suites = [
    stat("console/a/alpha.spec.ts", 10, 5, 1, { distinctPRs: 4 }),
    stat("console/b/beta.spec.ts", 20, 1, 1, { distinctPRs: 2 }),
    stat("console/c/gamma.spec.ts", 4, 2, 0, { distinctPRs: 3 }),
  ];

  it("sorts by the metric descending before any header is clicked", () => {
    renderTable(suites);
    // 60%, 50%, 10%
    expect(rowNames()).toStrictEqual([
      "alpha.spec.ts",
      "gamma.spec.ts",
      "beta.spec.ts",
    ]);
  });

  it("sorts by suite name in both directions", () => {
    renderTable(suites);
    click(headerButton("Suite / spec"));
    expect(rowNames()).toStrictEqual([
      "alpha.spec.ts",
      "beta.spec.ts",
      "gamma.spec.ts",
    ]);
    click(headerButton("Suite / spec"));
    expect(rowNames()).toStrictEqual([
      "gamma.spec.ts",
      "beta.spec.ts",
      "alpha.spec.ts",
    ]);
  });

  it("sorts by the metric rate in both directions", () => {
    renderTable(suites);
    click(headerButton("Unhealthy rate"));
    expect(rowNames()).toStrictEqual([
      "beta.spec.ts",
      "gamma.spec.ts",
      "alpha.spec.ts",
    ]);
    click(headerButton("Unhealthy rate"));
    expect(rowNames()).toStrictEqual([
      "alpha.spec.ts",
      "gamma.spec.ts",
      "beta.spec.ts",
    ]);
  });

  it("sorts by run count in both directions", () => {
    renderTable(suites);
    click(headerButton("Runs"));
    expect(rowNames()).toStrictEqual([
      "gamma.spec.ts",
      "alpha.spec.ts",
      "beta.spec.ts",
    ]);
    click(headerButton("Runs"));
    expect(rowNames()).toStrictEqual([
      "beta.spec.ts",
      "alpha.spec.ts",
      "gamma.spec.ts",
    ]);
  });

  it("sorts by failed-run count in both directions", () => {
    renderTable(suites);
    click(headerButton("Failed"));
    expect(rowNames()).toStrictEqual([
      "beta.spec.ts",
      "gamma.spec.ts",
      "alpha.spec.ts",
    ]);
    click(headerButton("Failed"));
    expect(rowNames()).toStrictEqual([
      "alpha.spec.ts",
      "gamma.spec.ts",
      "beta.spec.ts",
    ]);
  });

  it("sorts by flaked-run count in both directions", () => {
    renderTable(suites);
    click(headerButton("Flaked"));
    expect(rowNames()[0]).toBe("gamma.spec.ts");
    click(headerButton("Flaked"));
    expect(rowNames().at(-1)).toBe("gamma.spec.ts");
  });

  it("sorts by affected PR count in both directions", () => {
    renderTable(suites);
    click(headerButton("PRs affected"));
    expect(rowNames()).toStrictEqual([
      "beta.spec.ts",
      "gamma.spec.ts",
      "alpha.spec.ts",
    ]);
    click(headerButton("PRs affected"));
    expect(rowNames()).toStrictEqual([
      "alpha.spec.ts",
      "gamma.spec.ts",
      "beta.spec.ts",
    ]);
  });
});

describe("suite row contents", () => {
  it("renders the basename, the full path and the abbreviated branches", () => {
    renderTable([
      stat("console/crud/other-routes.spec.ts", 10, 5, 1, {
        branches: ["main", "release-5.1"],
      }),
    ]);
    const row = rowAt(0);
    expect(text(row)).toContain("other-routes.spec.ts");
    expect(text(row)).toContain("console/crud/other-routes.spec.ts");
    expect(cellText(0, 1)).toBe("main, 5.1");
  });

  it("omits the path line for a suite name without a slash", () => {
    renderTable([stat("Root Suite", 10, 5, 1)]);
    const [nameCell] = cells(rowAt(0));
    expect(queryAll("span[style]", nameCell)).toHaveLength(0);
  });

  it("renders the metric percentage with its numerator and denominator", () => {
    renderTable([stat("console/a.spec.ts", 10, 5, 1)]);
    expect(cellText(0, 2)).toBe("60% (6/10)");
  });

  it("renders the affected and total PR counts", () => {
    renderTable([stat("console/a.spec.ts", 10, 5, 1)]);
    expect(cellText(0, 7)).toBe("3 / 6");
  });

  it("renders a dash when no run carried a PR number", () => {
    renderTable([stat("console/a.spec.ts", 10, 5, 1, { totalPRs: 0 })]);
    expect(cellText(0, 7)).toBe("—");
  });

  it("links each row to a dptools search scoped to the job and window", () => {
    const { data } = renderTable([stat("console/a.spec.ts", 10, 5, 1)]);
    const link = query("tbody a");
    expect(link.getAttribute("href")).toBe(
      dptoolsUrl({
        searchTerm: "console/a.spec.ts",
        jobName: data.job.name,
        windowDays: data.windowDays,
      }),
    );
  });

  it.each([
    { appearedIn: 10, failedIn: 0, flakedIn: 0, title: "none Healthy" },
    { appearedIn: 20, failedIn: 1, flakedIn: 1, title: "minor Low flakiness" },
    { appearedIn: 8, failedIn: 1, flakedIn: 1, title: "moderate Moderate" },
    { appearedIn: 10, failedIn: 3, flakedIn: 2, title: "important High" },
    { appearedIn: 10, failedIn: 5, flakedIn: 1, title: "critical Critical" },
  ])(
    "labels $failedIn failed and $flakedIn flaked of $appearedIn runs as $title",
    ({ appearedIn, failedIn, flakedIn, title }) => {
      renderTable([
        stat("console/a.spec.ts", appearedIn, failedIn, flakedIn, {
          distinctPRs: 3,
        }),
      ]);
      expect(query("span[widget-type='Severity']").getAttribute("title")).toBe(
        title,
      );
    },
  );
});

describe("metric column selection", () => {
  const suite = stat("console/a.spec.ts", 10, 5, 2);

  it.each([
    { metric: "unhealthyRate" as const, label: "Unhealthy rate", cell: "70%" },
    { metric: "failureRate" as const, label: "Failure rate", cell: "50%" },
    { metric: "flakeRate" as const, label: "Flake rate", cell: "20%" },
  ])("shows $label for the $metric metric", ({ metric, label, cell }) => {
    renderTable([suite], { metric });
    expect(text(headerButton(label))).toBe(label);
    expect(cellText(0, 2).startsWith(cell)).toBe(true);
  });
});

describe("suite visibility filters", () => {
  const suites = [
    stat("console/healthy.spec.ts", 2, 1, 0, { distinctPRs: 1 }),
    stat("console/step.spec.ts", 10, 5, 1, { origin: "ci-operator" }),
    stat("console/real.spec.ts", 10, 5, 1),
  ];

  it("hides low-sample and ci-operator suites by default", () => {
    renderTable(suites);
    expect(rowNames()).toStrictEqual(["real.spec.ts"]);
  });

  it("reveals low-sample suites when the switch is on", () => {
    renderTable(suites, { showLowSample: true });
    expect(rowNames().toSorted()).toStrictEqual([
      "healthy.spec.ts",
      "real.spec.ts",
    ]);
  });

  it("reveals ci-operator step results when the switch is on", () => {
    renderTable(suites, { showCiOperator: true });
    expect(rowNames().toSorted()).toStrictEqual([
      "real.spec.ts",
      "step.spec.ts",
    ]);
  });

  it("matches the suite-name filter case-insensitively", () => {
    renderTable(suites, { suiteFilter: "REAL" });
    expect(rowNames()).toStrictEqual(["real.spec.ts"]);
  });

  it("renders no rows when nothing matches the filter", () => {
    renderTable(suites, { suiteFilter: "nothing-matches" });
    expect(rows()).toHaveLength(0);
  });

  it("restricts to suites with a QE-agent patch when asked", () => {
    renderTable(
      [
        stat("console/real.spec.ts", 10, 5, 1),
        stat("console/fixed.spec.ts", 10, 5, 1, { qeAgent: qeInfo() }),
      ],
      { onlyQeAgentFixes: true },
    );
    expect(rowNames()).toStrictEqual(["fixed.spec.ts"]);
  });
});

describe("QE-agent badges", () => {
  it("renders no badge for a suite the QE agent never saw", () => {
    renderTable([stat("console/real.spec.ts", 10, 5, 1)]);
    expect(queryAll("tbody .pf-v6-c-label")).toHaveLength(0);
  });

  it("renders the green fix badge when a patch targets the suite", () => {
    renderTable([
      stat("console/fixed.spec.ts", 10, 5, 1, { qeAgent: qeInfo() }),
    ]);
    const label = query("tbody .pf-v6-c-label");
    expect(text(label)).toBe("Fix proposed");
    expect(label.className).toContain("pf-m-green");
  });

  it("renders the blue analyzed badge when no patch targets the suite", () => {
    const analyzedOnly = qeInfo({
      patchRuns: 0,
      analyzedIn: 2,
      runs: [qeRun({ hasPatch: false })],
    });
    renderTable([
      stat("console/seen.spec.ts", 10, 5, 1, { qeAgent: analyzedOnly }),
    ]);
    const label = query("tbody .pf-v6-c-label");
    expect(text(label)).toBe("QE-analyzed");
    expect(label.className).toContain("pf-m-blue");
  });

  it("lists the distinct verification statuses in the fix tooltip", () => {
    vi.useFakeTimers();
    const mixed = qeInfo({
      patchRuns: 2,
      runs: [
        qeRun({ verificationStatus: "verified" }),
        qeRun({ buildId: "2097545731324776449", verificationStatus: null }),
        qeRun({ buildId: "2097545731324776450", hasPatch: false }),
      ],
    });
    renderTable([stat("console/fixed.spec.ts", 10, 5, 1, { qeAgent: mixed })]);
    hover(query("tbody .pf-v6-c-label"));
    expect(tooltipText()).toBe(
      "QE agent proposed a fix patch in 2 run(s) — verification: verified, unknown",
    );
  });

  it("falls back to unknown when every patch run records a blank status", () => {
    vi.useFakeTimers();
    const blank = qeInfo({ runs: [qeRun({ verificationStatus: "" })] });
    renderTable([stat("console/fixed.spec.ts", 10, 5, 1, { qeAgent: blank })]);
    hover(query("tbody .pf-v6-c-label"));
    expect(tooltipText()).toBe(
      "QE agent proposed a fix patch in 1 run(s) — verification: unknown",
    );
  });

  it("explains in the tooltip that no fix was proposed", () => {
    vi.useFakeTimers();
    const analyzedOnly = qeInfo({
      patchRuns: 0,
      analyzedIn: 3,
      runs: [qeRun({ hasPatch: false })],
    });
    renderTable([
      stat("console/seen.spec.ts", 10, 5, 1, { qeAgent: analyzedOnly }),
    ]);
    hover(query("tbody .pf-v6-c-label"));
    expect(tooltipText()).toBe(
      "QE agent analyzed this suite in 3 run(s) — no fix proposed for it",
    );
  });
});

describe("suite selection", () => {
  it("reports the suite when its row is clicked", () => {
    const suite = stat("console/a.spec.ts", 10, 5, 1);
    const { onSelectSuite } = renderTable([suite]);
    click(rowAt(0));
    expect(onSelectSuite).toHaveBeenCalledTimes(1);
    expect(onSelectSuite).toHaveBeenCalledWith(suite);
  });

  it("reports the suite once when its name link is clicked", () => {
    const suite = stat("console/a.spec.ts", 10, 5, 1);
    const { onSelectSuite } = renderTable([suite]);
    click(query("tbody button.pf-v6-c-button"));
    expect(onSelectSuite).toHaveBeenCalledTimes(1);
    expect(onSelectSuite).toHaveBeenCalledWith(suite);
  });

  it("does not select the suite when the dptools link is clicked", () => {
    const { onSelectSuite } = renderTable([
      stat("console/a.spec.ts", 10, 5, 1),
    ]);
    clickLink(query("tbody a"));
    expect(onSelectSuite).not.toHaveBeenCalled();
  });
});
