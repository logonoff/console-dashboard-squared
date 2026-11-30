// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Analysis, SuiteStat } from "@/lib/ci/types";
import { analysis, suiteStat } from "@/testing/fixtures";
import {
  byLabel,
  click,
  flush,
  query,
  queryAll,
  render,
  text,
  unmountAll,
} from "@/testing/render";
import { HeatmapGrid } from "./HeatmapGrid";

afterEach(() => {
  unmountAll();
});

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

const withSuites = (suites: SuiteStat[]): Analysis => analysis({ suites });

const grid = (
  suites: SuiteStat[],
  props: Partial<{
    metric: "unhealthyRate" | "failureRate" | "flakeRate";
    suiteFilter: string;
    showLowSample: boolean;
    showCiOperator: boolean;
    onSelectSuite: (suite: SuiteStat) => void;
  }> = {},
) => (
  <HeatmapGrid
    analysis={withSuites(suites)}
    metric={props.metric ?? "unhealthyRate"}
    suiteFilter={props.suiteFilter ?? ""}
    showLowSample={props.showLowSample ?? false}
    showCiOperator={props.showCiOperator ?? false}
    onSelectSuite={props.onSelectSuite ?? (() => {})}
  />
);

describe("compact suite grid rendering", () => {
  it("renders no cells and the idle hint for an empty suite list", () => {
    const { container } = render(grid([]));
    expect(
      queryAll("button", byLabel("Test suite grid", container)),
    ).toHaveLength(0);
    expect(text(container)).toContain(
      "Hover a cell for details · click to open",
    );
  });

  it("labels each cell with the suite name, rounded rate and metric", () => {
    const { container } = render(
      grid([rated("console/crud/a.spec.ts", 0.4)], { metric: "failureRate" }),
    );
    expect(
      byLabel("console/crud/a.spec.ts — 40% failureRate", container)
        .isConnected,
    ).toBe(true);
  });

  it("reads the selected metric rather than the unhealthy rate", () => {
    const suite = rated("console/crud/a.spec.ts", 0.4, {
      flakedIn: 2,
      flakeRate: 0.2,
    });
    const { container } = render(grid([suite], { metric: "flakeRate" }));
    expect(
      byLabel("console/crud/a.spec.ts — 20% flakeRate", container).isConnected,
    ).toBe(true);
  });

  it("tints each rate bucket differently", () => {
    const { container } = render(
      grid([
        rated("console/a.spec.ts", 0),
        rated("console/b.spec.ts", 0.05),
        rated("console/c.spec.ts", 0.2),
        rated("console/d.spec.ts", 0.4),
        rated("console/e.spec.ts", 0.8),
      ]),
    );
    const classes = queryAll("button", container).map((cell) => cell.className);
    expect(classes).toHaveLength(5);
    expect(new Set(classes).size).toBe(5);
  });
});

describe("compact suite grid hover readout", () => {
  it("describes the pointed-at suite and restores the hint on exit", () => {
    const { container } = render(
      grid([rated("console/crud/other-routes.spec.ts", 0.4)]),
    );
    const cell = query("button", container);

    flush(() => {
      cell.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    expect(text(container)).toContain(
      "other-routes.spec.ts 40% unhealthy — 10 runs",
    );

    flush(() => {
      cell.dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
    });
    expect(text(container)).toContain(
      "Hover a cell for details · click to open",
    );
  });

  it("describes the focused suite and restores the hint on blur", () => {
    const { container } = render(
      grid([rated("console/crud/other-routes.spec.ts", 0.4)]),
    );
    const cell = query("button", container);

    flush(() => {
      cell.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    });
    expect(text(container)).toContain(
      "other-routes.spec.ts 40% unhealthy — 10 runs",
    );

    flush(() => {
      cell.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    expect(text(container)).toContain(
      "Hover a cell for details · click to open",
    );
  });
});

describe("compact suite grid filtering", () => {
  it("hides low-sample suites unless the switch is on", () => {
    const suites = [
      rated("console/crud/healthy.spec.ts", 0.4, { distinctPRs: 1 }),
      rated("console/crud/steady.spec.ts", 0.4),
    ];
    const { container, rerender } = render(grid(suites));
    expect(queryAll("button", container)).toHaveLength(1);

    rerender(grid(suites, { showLowSample: true }));
    expect(queryAll("button", container)).toHaveLength(2);
  });

  it("hides ci-operator step results unless the switch is on", () => {
    const suites = [
      rated("step-graph", 0.4, { origin: "ci-operator" }),
      rated("console/crud/steady.spec.ts", 0.4),
    ];
    const { container, rerender } = render(grid(suites));
    expect(queryAll("button", container)).toHaveLength(1);

    rerender(grid(suites, { showCiOperator: true }));
    expect(queryAll("button", container)).toHaveLength(2);
  });

  it("keeps only suites whose name contains the filter, case-insensitively", () => {
    const suites = [
      rated("console/crud/alertmanager.spec.ts", 0.4),
      rated("console/crud/other-routes.spec.ts", 0.4),
    ];
    const { container } = render(grid(suites, { suiteFilter: "ALERT" }));
    const cells = queryAll("button", container);
    expect(cells).toHaveLength(1);
    expect(cells[0].getAttribute("aria-label")).toContain(
      "alertmanager.spec.ts",
    );
  });
});

describe("compact suite grid selection", () => {
  it("passes the clicked suite to the callback", () => {
    const onSelectSuite = vi.fn<(suite: SuiteStat) => void>();
    const suite = rated("console/crud/alertmanager.spec.ts", 0.4);
    const { container } = render(grid([suite], { onSelectSuite }));

    click(query("button", container));

    expect(onSelectSuite).toHaveBeenCalledTimes(1);
    expect(onSelectSuite).toHaveBeenCalledWith(suite);
  });
});
