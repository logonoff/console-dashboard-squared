// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Analysis, Build, SuiteStat } from "@/lib/ci/types";
import { analysis, build, suiteStat } from "@/testing/fixtures";
import {
  byLabel,
  click,
  flush,
  keyDown,
  query,
  queryAll,
  render,
  text,
  unmountAll,
} from "@/testing/render";
import { HeatmapMatrix } from "./HeatmapMatrix";

afterEach(() => {
  unmountAll();
  vi.useRealTimers();
});

/** Noon local time, so the MM/DD header does not depend on the runner's zone. */
const localIso = (monthIndex: number, day: number): string =>
  new Date(2026, monthIndex, day, 12).toISOString();

const NEWEST = "2097545731324776448";
const MIDDLE = "2097545731324776449";
const OLDEST = "2097545731324776450";

const BUILDS: Build[] = [
  build({ id: NEWEST, startedIso: localIso(10, 24) }),
  build({ id: MIDDLE, startedIso: localIso(10, 23), prNumber: null }),
  build({ id: OLDEST, startedIso: localIso(9, 2) }),
];

const rated = (
  name: string,
  rate: number,
  overrides: Partial<SuiteStat> = {},
): SuiteStat =>
  suiteStat({
    name,
    appearedIn: 10,
    failedIn: Math.round(rate * 10),
    flakedIn: 0,
    failureRate: rate,
    flakeRate: 0,
    unhealthyRate: rate,
    distinctPRs: 3,
    ...overrides,
  });

const withData = (suites: SuiteStat[], builds: Build[] = BUILDS): Analysis =>
  analysis({ builds, suites });

/** Suite basenames of the rendered data rows, in order. */
const rowNames = (root: HTMLElement): string[] =>
  queryAll('[role="row"]', root)
    .slice(1)
    .map((row) => text(queryAll('[role="gridcell"]', row)[0]));

const matrix = (
  suites: SuiteStat[],
  props: Partial<{
    builds: Build[];
    metric: "unhealthyRate" | "failureRate" | "flakeRate";
    suiteFilter: string;
    showLowSample: boolean;
    showCiOperator: boolean;
    onSelectSuite: (suite: SuiteStat) => void;
  }> = {},
) => (
  <HeatmapMatrix
    analysis={withData(suites, props.builds ?? BUILDS)}
    metric={props.metric ?? "unhealthyRate"}
    suiteFilter={props.suiteFilter ?? ""}
    showLowSample={props.showLowSample ?? false}
    showCiOperator={props.showCiOperator ?? false}
    onSelectSuite={props.onSelectSuite ?? (() => {})}
  />
);

describe("suite-by-run matrix header", () => {
  it("renders one dated column per build, in analysis order", () => {
    const { container } = render(matrix([]));
    const headers = queryAll('[role="columnheader"]', container).map((cell) =>
      text(cell),
    );
    expect(headers).toStrictEqual([
      "Suite / spec",
      "Rate (k/n)",
      "11/24",
      "11/23",
      "10/02",
    ]);
  });

  it("falls back to a question mark for a build with no start time", () => {
    const { container } = render(
      matrix([], { builds: [build({ startedIso: "" })] }),
    );
    const headers = queryAll('[role="columnheader"]', container).map((cell) =>
      text(cell),
    );
    expect(headers).toStrictEqual(["Suite / spec", "Rate (k/n)", "?"]);
  });

  it("renders no data rows for an empty suite list", () => {
    const { container } = render(matrix([]));
    expect(queryAll('[role="row"]', container)).toHaveLength(1);
    expect(query('[role="grid"]', container)).toBe(
      byLabel("Test suite failure matrix", container),
    );
  });
});

describe("suite-by-run matrix rows", () => {
  const suite = rated("console/crud/other-routes.spec.ts", 0.4, {
    failedIn: 3,
    flakedIn: 1,
    failureRate: 0.3,
    flakeRate: 0.1,
    unhealthyRate: 0.4,
    cells: { [NEWEST]: "fail", [MIDDLE]: "flake" },
  });

  it("shows the suite basename and the rate over its denominator", () => {
    const { container } = render(matrix([suite]));
    const [, row] = queryAll('[role="row"]', container);
    const cells = queryAll('[role="gridcell"]', row).map((cell) => text(cell));
    expect(cells[0]).toBe("other-routes.spec.ts");
    expect(cells[1]).toBe("40% (4/10)");
  });

  it("counts only hard failures or only flakes when that metric is selected", () => {
    const { container, rerender } = render(
      matrix([suite], { metric: "failureRate" }),
    );
    expect(text(queryAll('[role="gridcell"]', container)[1])).toBe(
      "30% (3/10)",
    );

    rerender(matrix([suite], { metric: "flakeRate" }));
    expect(text(queryAll('[role="gridcell"]', container)[1])).toBe(
      "10% (1/10)",
    );
  });

  it("tints the rate cell by bucket", () => {
    const { container } = render(
      matrix([
        rated("console/low.spec.ts", 0.05),
        rated("console/med.spec.ts", 0.15),
        rated("console/high.spec.ts", 0.5),
      ]),
    );
    const rateCells = queryAll('[role="row"]', container)
      .slice(1)
      .map((row) => queryAll('[role="gridcell"]', row)[1].className);
    expect(new Set(rateCells).size).toBe(3);
  });

  it("marks runs with no recorded cell as no data", () => {
    const { container } = render(matrix([suite]));
    expect(
      byLabel(`other-routes.spec.ts — build ${NEWEST} — failed`, container)
        .isConnected,
    ).toBe(true);
    expect(
      byLabel(`other-routes.spec.ts — build ${MIDDLE} — flaked`, container)
        .isConnected,
    ).toBe(true);
    expect(
      byLabel(`other-routes.spec.ts — build ${OLDEST} — no data`, container)
        .isConnected,
    ).toBe(true);
  });
});

describe("suite-by-run matrix filtering", () => {
  const suites = [
    rated("console/crud/alertmanager.spec.ts", 0.4),
    rated("console/crud/other-routes.spec.ts", 0.4),
    rated("console/crud/rare.spec.ts", 0.4, { distinctPRs: 1 }),
    rated("step-graph", 0.4, { origin: "ci-operator" }),
  ];

  it("hides low-sample and ci-operator suites by default", () => {
    const { container } = render(matrix(suites));
    expect(rowNames(container)).toStrictEqual([
      "alertmanager.spec.ts",
      "other-routes.spec.ts",
    ]);
  });

  it("reveals them when both switches are on", () => {
    const { container } = render(
      matrix(suites, { showLowSample: true, showCiOperator: true }),
    );
    expect(rowNames(container)).toStrictEqual([
      "alertmanager.spec.ts",
      "other-routes.spec.ts",
      "rare.spec.ts",
      "step-graph",
    ]);
  });

  it("keeps only suites matching the filter text, case-insensitively", () => {
    const { container } = render(matrix(suites, { suiteFilter: "ALERT" }));
    expect(rowNames(container)).toStrictEqual(["alertmanager.spec.ts"]);
  });

  it("caps the rendered rows at 150 suites", () => {
    const many = Array.from({ length: 170 }, (_, i) =>
      rated(`console/spec-${i}.spec.ts`, 0.4),
    );
    const { container } = render(matrix(many));
    expect(queryAll('[role="row"]', container)).toHaveLength(151);
  });
});

describe("suite-by-run matrix selection", () => {
  const suite = rated("console/crud/alertmanager.spec.ts", 0.4, {
    cells: { [NEWEST]: "fail" },
  });

  it("selects the suite when its label is clicked", () => {
    const onSelectSuite = vi.fn<(suite: SuiteStat) => void>();
    const { container } = render(matrix([suite], { onSelectSuite }));
    click(queryAll('[role="gridcell"]', container)[0]);
    expect(onSelectSuite).toHaveBeenCalledWith(suite);
  });

  it("selects the suite when Enter is pressed on its label, and ignores other keys", () => {
    // Enter also opens the label's tooltip; fake timers settle it inside act.
    vi.useFakeTimers();
    const onSelectSuite = vi.fn<(suite: SuiteStat) => void>();
    const { container } = render(matrix([suite], { onSelectSuite }));
    const [label] = queryAll('[role="gridcell"]', container);

    keyDown(label, "a");
    expect(onSelectSuite).not.toHaveBeenCalled();

    keyDown(label, "Enter");
    flush(() => {
      vi.runAllTimers();
    });
    vi.useRealTimers();

    expect(onSelectSuite).toHaveBeenCalledTimes(1);
    expect(onSelectSuite).toHaveBeenCalledWith(suite);
  });

  it("selects the suite when one of its run cells is clicked", () => {
    const onSelectSuite = vi.fn<(suite: SuiteStat) => void>();
    const { container } = render(matrix([suite], { onSelectSuite }));
    click(
      byLabel(`alertmanager.spec.ts — build ${NEWEST} — failed`, container),
    );
    expect(onSelectSuite).toHaveBeenCalledTimes(1);
    expect(onSelectSuite).toHaveBeenCalledWith(suite);
  });
});
