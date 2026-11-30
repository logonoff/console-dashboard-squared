// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { REPOSITORIES, type Repository } from "@/lib/ci/repository";
import type { BranchEntry, JobRef } from "@/lib/ci/types";
import { jobRef } from "@/testing/fixtures";
import {
  byLabel,
  change,
  click,
  query,
  queryAll,
  render,
  text,
  unmountAll,
} from "@/testing/render";
import { AGGREGATE_BRANCH, ControlBar } from "./ControlBar";

afterEach(() => {
  unmountAll();
});

const consoleRepo = REPOSITORIES["openshift/console"];
const operatorRepo = REPOSITORIES["openshift/console-operator"];

type Props = Parameters<typeof ControlBar>[0];

const branches: BranchEntry[] = [
  { id: "main", jobs: [] },
  { id: "release-5.1", jobs: [] },
];

const jobs: JobRef[] = [
  jobRef({ suffix: "e2e-gcp-console" }),
  jobRef({
    suffix: "e2e-cypress",
    name: "pull-ci-openshift-console-main-e2e-cypress",
    lastRunIso: "2020-01-01T00:00:00Z",
  }),
  jobRef({
    suffix: "e2e-no-date",
    name: "pull-ci-openshift-console-main-e2e-no-date",
    lastRunIso: null,
  }),
];

function spies() {
  return {
    onRepoChange: vi.fn<(r: Repository) => void>(),
    onBranchChange: vi.fn<(b: string) => void>(),
    onJobChange: vi.fn<(j: string) => void>(),
    onWindowChange: vi.fn<(d: number) => void>(),
    onViewChange: vi.fn<Props["onViewChange"]>(),
    onMetricChange: vi.fn<Props["onMetricChange"]>(),
    onSuiteFilterChange: vi.fn<(v: string) => void>(),
    onShowLowSampleChange: vi.fn<(v: boolean) => void>(),
    onShowCiOperatorChange: vi.fn<(v: boolean) => void>(),
    onOnlyQeAgentFixesChange: vi.fn<(v: boolean) => void>(),
    onRefresh: vi.fn<() => void>(),
    onForceRefresh: vi.fn<() => void>(),
    onExportCsv: vi.fn<() => void>(),
    onBulkPrompt: vi.fn<() => void>(),
  };
}

function barProps(
  overrides: Partial<Props>,
  handlers: ReturnType<typeof spies>,
): Props {
  return {
    repositories: [consoleRepo, operatorRepo],
    selectedRepo: consoleRepo,
    branches,
    selectedBranch: "main",
    jobs,
    selectedJob: jobs[0].name,
    windowDays: 14,
    view: "table",
    hasCrpTimings: false,
    metric: "unhealthyRate",
    suiteFilter: "",
    showLowSample: false,
    showCiOperator: false,
    onlyQeAgentFixes: false,
    loading: false,
    hasAnalysis: true,
    ...handlers,
    ...overrides,
  };
}

/** Explicit props rather than a spread, which the lint config forbids in JSX. */
function bar(props: Props) {
  return (
    <ControlBar
      repositories={props.repositories}
      selectedRepo={props.selectedRepo}
      onRepoChange={props.onRepoChange}
      branches={props.branches}
      selectedBranch={props.selectedBranch}
      onBranchChange={props.onBranchChange}
      jobs={props.jobs}
      selectedJob={props.selectedJob}
      onJobChange={props.onJobChange}
      windowDays={props.windowDays}
      onWindowChange={props.onWindowChange}
      view={props.view}
      hasCrpTimings={props.hasCrpTimings}
      onViewChange={props.onViewChange}
      metric={props.metric}
      onMetricChange={props.onMetricChange}
      suiteFilter={props.suiteFilter}
      onSuiteFilterChange={props.onSuiteFilterChange}
      showLowSample={props.showLowSample}
      onShowLowSampleChange={props.onShowLowSampleChange}
      showCiOperator={props.showCiOperator}
      onShowCiOperatorChange={props.onShowCiOperatorChange}
      onlyQeAgentFixes={props.onlyQeAgentFixes}
      onOnlyQeAgentFixesChange={props.onOnlyQeAgentFixesChange}
      loading={props.loading}
      onRefresh={props.onRefresh}
      onForceRefresh={props.onForceRefresh}
      hasAnalysis={props.hasAnalysis}
      onExportCsv={props.onExportCsv}
      onBulkPrompt={props.onBulkPrompt}
    />
  );
}

function renderBar(overrides: Partial<Props> = {}) {
  const handlers = spies();
  const props = barProps(overrides, handlers);
  const result = render(bar(props));
  return { ...result, handlers, props };
}

/** The repo, branch, job and window menu toggles, in toolbar order. */
function toggles(): HTMLElement[] {
  return queryAll("button.pf-v6-c-menu-toggle");
}

function toggleAt(index: number): HTMLElement {
  return toggles()[index];
}

function toggleLabel(index: number): string {
  return text(toggleAt(index));
}

function menuItems(): HTMLElement[] {
  return queryAll("button.pf-v6-c-menu__item");
}

function optionLabel(item: Element): string {
  const label = item.querySelector(".pf-v6-c-menu__item-text");
  return label === null ? "" : label.textContent.trim();
}

/** Click the open menu's option whose primary text equals `label`. */
function chooseOption(label: string): void {
  const item = menuItems().find((element) => optionLabel(element) === label);
  if (!item) {
    throw new Error(`No menu option labelled ${JSON.stringify(label)}`);
  }
  click(item);
}

function optionLabels(): string[] {
  return menuItems().map((item) => optionLabel(item));
}

function buttonByText(label: string): HTMLElement {
  const match = queryAll("button").find((element) => text(element) === label);
  if (!match) {
    throw new Error(`No button labelled ${JSON.stringify(label)}`);
  }
  return match;
}

function isDisabled(label: string): boolean {
  return buttonByText(label).hasAttribute("disabled");
}

describe("repository picker", () => {
  it("shows the selected repository name and reports the chosen one", () => {
    const { handlers } = renderBar();
    expect(toggleLabel(0)).toBe("OpenShift Console");

    click(toggleAt(0));
    expect(optionLabels()).toStrictEqual([
      "OpenShift Console",
      "Console Operator",
    ]);

    chooseOption("Console Operator");
    expect(handlers.onRepoChange).toHaveBeenCalledTimes(1);
    expect(handlers.onRepoChange).toHaveBeenCalledWith(operatorRepo);
  });

  it("closes without reporting a change when the slug is no longer in the list", () => {
    const repositories = [consoleRepo, operatorRepo];
    const { handlers } = renderBar({ repositories });

    click(toggleAt(0));
    // The rendered menu outlives the array it was built from; the lookup guard
    // is what keeps an unknown slug from being reported as a selection.
    repositories.length = 0;
    chooseOption("Console Operator");

    expect(handlers.onRepoChange).not.toHaveBeenCalled();
    expect(menuItems()).toHaveLength(0);
  });

  it("collapses the menu when the toggle is clicked a second time", () => {
    renderBar();
    click(toggleAt(0));
    expect(menuItems().length).toBeGreaterThan(0);
    click(toggleAt(0));
    expect(menuItems()).toHaveLength(0);
  });
});

describe("branch picker", () => {
  it("prompts for a branch when none is selected", () => {
    renderBar({ selectedBranch: null, selectedJob: null });
    expect(toggleLabel(1)).toBe("Select branch");
  });

  it("labels the aggregate selection as All branches", () => {
    renderBar({ selectedBranch: AGGREGATE_BRANCH });
    expect(toggleLabel(1)).toBe("All branches");
  });

  it("offers the aggregate option ahead of every discovered branch", () => {
    const { handlers } = renderBar();
    expect(toggleLabel(1)).toBe("main");

    click(toggleAt(1));
    expect(optionLabels()).toStrictEqual([
      "All branches",
      "main",
      "release-5.1",
    ]);

    chooseOption("release-5.1");
    expect(handlers.onBranchChange).toHaveBeenCalledWith("release-5.1");
  });

  it("reports the aggregate branch when All branches is chosen", () => {
    const { handlers } = renderBar();
    click(toggleAt(1));
    chooseOption("All branches");
    expect(handlers.onBranchChange).toHaveBeenCalledWith(AGGREGATE_BRANCH);
  });
});

describe("job picker", () => {
  it("is disabled and unopenable until a branch is selected", () => {
    renderBar({ selectedBranch: null, selectedJob: null });
    const toggle = toggleAt(2);
    expect(toggle.hasAttribute("disabled")).toBe(true);
    expect(text(toggle)).toBe("Select job");

    click(toggle);
    expect(menuItems()).toHaveLength(0);
  });

  it("shows the suffix of the selected job and reports the chosen job name", () => {
    const { handlers } = renderBar();
    expect(toggleLabel(2)).toBe("e2e-gcp-console");

    click(toggleAt(2));
    expect(optionLabels()).toStrictEqual([
      "e2e-gcp-console",
      "e2e-cypress",
      "e2e-no-date",
    ]);

    chooseOption("e2e-cypress");
    expect(handlers.onJobChange).toHaveBeenCalledWith(
      "pull-ci-openshift-console-main-e2e-cypress",
    );
  });

  it("falls back to the raw job name when the selection is not in the list", () => {
    renderBar({ selectedJob: "pull-ci-openshift-console-main-gone" });
    expect(toggleLabel(2)).toBe("pull-ci-openshift-console-main-gone");
  });

  it("marks only jobs whose last run predates the staleness threshold", () => {
    renderBar();
    click(toggleAt(2));
    const descriptions = menuItems().map((item) => {
      const note = item.querySelector(".pf-v6-c-menu__item-description");
      return note === null ? "" : note.textContent.trim();
    });
    expect(descriptions).toStrictEqual(["", "⚠ stale", ""]);
  });
});

describe("window picker", () => {
  it("lists the fixed windows and reports the chosen day count", () => {
    const { handlers } = renderBar();
    expect(toggleLabel(3)).toBe("14d");

    click(toggleAt(3));
    expect(optionLabels()).toStrictEqual(["7 days", "14 days", "30 days"]);

    chooseOption("30 days");
    expect(handlers.onWindowChange).toHaveBeenCalledWith(30);
  });
});

describe("view and metric toggles", () => {
  it("marks the active view and reports each of the other views", () => {
    const { handlers } = renderBar();
    expect(query("#view-table").getAttribute("aria-pressed")).toBe("true");
    expect(query("#view-matrix").getAttribute("aria-pressed")).toBe("false");

    click(query("#view-matrix"));
    click(query("#view-grid"));
    click(query("#view-table"));
    expect(handlers.onViewChange.mock.calls.flat()).toStrictEqual([
      "matrix",
      "grid",
      "table",
    ]);
  });

  it("hides the timings view unless the console repo has timing data", () => {
    const { rerender, props } = renderBar({ hasCrpTimings: false });
    expect(queryAll("#view-timings")).toHaveLength(0);

    rerender(
      bar({ ...props, hasCrpTimings: true, selectedRepo: operatorRepo }),
    );
    expect(queryAll("#view-timings")).toHaveLength(0);
  });

  it("offers the timings view for the console repo when timings exist", () => {
    const { handlers } = renderBar({ hasCrpTimings: true });
    click(query("#view-timings"));
    expect(handlers.onViewChange).toHaveBeenCalledWith("timings");
  });

  it("reports every metric and marks the active one", () => {
    const { handlers } = renderBar({ metric: "flakeRate" });
    expect(query("#m-flake").getAttribute("aria-pressed")).toBe("true");
    expect(query("#m-unhealthy").getAttribute("aria-pressed")).toBe("false");

    click(query("#m-unhealthy"));
    click(query("#m-fail"));
    click(query("#m-flake"));
    expect(handlers.onMetricChange.mock.calls.flat()).toStrictEqual([
      "unhealthyRate",
      "failureRate",
      "flakeRate",
    ]);
  });

  it("drops the metric toggles and suite filters in the timings view", () => {
    renderBar({ view: "timings", hasCrpTimings: true });
    expect(queryAll("#m-unhealthy")).toHaveLength(0);
    expect(queryAll(".pf-v6-c-text-input-group__text-input")).toHaveLength(0);
    expect(queryAll("input[type='checkbox']")).toHaveLength(0);
  });
});

describe("suite filter input", () => {
  it("reports each typed value", () => {
    const { handlers } = renderBar();
    const input = query("input.pf-v6-c-text-input-group__text-input");
    change(input as HTMLInputElement, "crud");
    expect(handlers.onSuiteFilterChange).toHaveBeenCalledWith("crud");
  });

  it("reports an empty filter when the reset button is pressed", () => {
    const { handlers } = renderBar({ suiteFilter: "crud" });
    click(byLabel("Reset"));
    expect(handlers.onSuiteFilterChange).toHaveBeenCalledWith("");
  });
});

describe("visibility switches", () => {
  it("reports the low-sample switch flipping on and back off", () => {
    const { handlers, rerender, props } = renderBar();
    click(byLabel("Show low sample suites"));
    expect(handlers.onShowLowSampleChange).toHaveBeenCalledWith(true);

    rerender(bar({ ...props, showLowSample: true }));
    click(byLabel("Show low sample suites"));
    expect(handlers.onShowLowSampleChange).toHaveBeenLastCalledWith(false);
  });

  it("reports the CI step switch", () => {
    const { handlers } = renderBar();
    click(byLabel("Show CI operator step results"));
    expect(handlers.onShowCiOperatorChange).toHaveBeenCalledWith(true);
  });

  it("offers the QE-agent switch only for the console repo in the table view", () => {
    const { handlers } = renderBar();
    click(byLabel("Filter suites with QE-agent fixes"));
    expect(handlers.onOnlyQeAgentFixesChange).toHaveBeenCalledWith(true);
  });

  it("hides the QE-agent switch outside the table view", () => {
    renderBar({ view: "grid" });
    const switches = queryAll(
      "[aria-label='Filter suites with QE-agent fixes']",
    );
    expect(switches).toHaveLength(0);
  });

  it("hides the QE-agent switch for repositories without QE artifacts", () => {
    renderBar({ selectedRepo: operatorRepo });
    const switches = queryAll(
      "[aria-label='Filter suites with QE-agent fixes']",
    );
    expect(switches).toHaveLength(0);
  });
});

describe("toolbar actions", () => {
  it("invokes each action handler", () => {
    const { handlers } = renderBar();
    click(buttonByText("Export CSV"));
    click(buttonByText("Bulk triage prompt"));
    click(buttonByText("Refresh"));
    click(byLabel("Re-download artifacts"));

    expect(handlers.onExportCsv).toHaveBeenCalledTimes(1);
    expect(handlers.onBulkPrompt).toHaveBeenCalledTimes(1);
    expect(handlers.onRefresh).toHaveBeenCalledTimes(1);
    expect(handlers.onForceRefresh).toHaveBeenCalledTimes(1);
  });

  it("disables the analysis actions when no analysis is loaded", () => {
    renderBar({ hasAnalysis: false });
    expect(isDisabled("Export CSV")).toBe(true);
    expect(isDisabled("Bulk triage prompt")).toBe(true);
  });

  it("disables every action while a load is in flight", () => {
    renderBar({ loading: true });
    expect(isDisabled("Export CSV")).toBe(true);
    expect(isDisabled("Bulk triage prompt")).toBe(true);
    expect(byLabel("Re-download artifacts").hasAttribute("disabled")).toBe(
      true,
    );
    expect(queryAll("button.pf-m-progress")).toHaveLength(1);
  });

  it("disables the export and bulk prompt in the timings view", () => {
    renderBar({ view: "timings", hasCrpTimings: true });
    expect(isDisabled("Export CSV")).toBe(true);
    expect(isDisabled("Bulk triage prompt")).toBe(true);
  });
});
