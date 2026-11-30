// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CrpTimingAnalysis, CrpTimingResult } from "@/lib/ci/types";
import { build, crpAttempt, crpTimingResult } from "@/testing/fixtures";
import {
  byLabel,
  change,
  click,
  flush,
  query,
  queryAll,
  render,
  text,
  unmountAll,
} from "@/testing/render";

// ECharts cannot lay a chart out under jsdom — it measures text through a real
// canvas — so the chart surface is replaced with a marker element.
vi.mock(import("@patternfly/react-charts/echarts"), () => ({
  Charts: ({ width, height }: { width?: number; height?: number }) => (
    <div className="chart-stub" data-width={width} data-height={height} />
  ),
}));

const { CrpTimingsView } = await import("./CrpTimingsView");

const observers: ResizeObserverCallback[] = [];
const noop = (): void => {};

const RecordingResizeObserver = function RecordingResizeObserver(
  callback: ResizeObserverCallback,
) {
  observers.push(callback);
  return { observe: noop, unobserve: noop, disconnect: noop };
} as unknown as typeof ResizeObserver;

/** Report a layout width to every mounted chart container so the chart renders. */
function resizeCharts(width: number): void {
  flush(() => {
    for (const callback of observers) {
      callback(
        [{ contentRect: { width } } as ResizeObserverEntry],
        {} as ResizeObserver,
      );
    }
  });
}

beforeEach(() => {
  observers.length = 0;
  vi.stubGlobal("ResizeObserver", RecordingResizeObserver);
});

afterEach(() => {
  vi.unstubAllGlobals();
  unmountAll();
});

const withTimings = build({
  id: "2097545731324776448",
  prNumber: 17_149,
  startedIso: "2026-11-20T10:00:00.000Z",
  startedMs: 1,
});

const postMerge = build({
  id: "2097545731324776449",
  prNumber: null,
  startedIso: "2026-11-21T10:00:00.000Z",
  startedMs: 2,
  objectPrefix:
    "pr-logs/pull/openshift_console/999/pull-ci-openshift-console-main-e2e-gcp-console/2097545731324776449/",
});

const withoutTimings = build({
  id: "2097545731324776450",
  startedIso: "2026-11-22T10:00:00.000Z",
  startedMs: 3,
});

const errored = build({
  id: "2097545731324776451",
  startedIso: "2026-11-23T10:00:00.000Z",
  startedMs: 4,
});

const results: CrpTimingResult[] = [
  crpTimingResult({
    buildId: withTimings.id,
    attempts: [
      crpAttempt({
        retry: 0,
        sourcePath: "artifacts/e2e-gcp-console/crp-blame/attempt-0.json",
        loads: [
          // "sum" deliberately follows another metric: it is sorted to the
          // front of the picker regardless of the order it was recorded in.
          [
            { name: "LoadingBox", duration: 40 },
            { name: "sum", duration: 100 },
            { name: "LoadingBox", duration: 10 },
          ],
          [
            { name: "sum", duration: 200 },
            { name: "Chart", duration: 25 },
          ],
        ],
      }),
      crpAttempt({
        retry: 1,
        sourcePath: "artifacts/e2e-gcp-console/crp-blame/attempt-1.json",
        loads: [[{ name: "sum", duration: 300 }]],
      }),
    ],
  }),
  crpTimingResult({
    buildId: postMerge.id,
    attempts: [
      crpAttempt({
        retry: 0,
        sourcePath: "artifacts/e2e-gcp-console/crp-blame/post-merge.json",
        loads: [[{ name: "sum", duration: 500 }]],
      }),
    ],
  }),
  crpTimingResult({
    buildId: errored.id,
    status: "error",
    attempts: [],
    error: "GCS 503",
  }),
];

const fullAnalysis: CrpTimingAnalysis = {
  builds: [withTimings, postMerge, withoutTimings, errored],
  results,
};

const JOB = "pull-ci-openshift-console-main-e2e-gcp-console";

function renderView(
  analysis: CrpTimingAnalysis = fullAnalysis,
  jobNames: string[] = [JOB],
) {
  return render(
    <CrpTimingsView analysis={analysis} jobNames={jobNames} windowDays={14} />,
  );
}

function picker(label: string): HTMLSelectElement {
  return byLabel(label) as HTMLSelectElement;
}

function shareEnabled(label: string): boolean {
  return !byLabel(label).hasAttribute("disabled");
}

function measurementRows(): string[][] {
  return queryAll("tbody tr").map((row) =>
    [...row.children].map((cell) => text(cell)),
  );
}

describe("timings with no recorded samples", () => {
  it("explains that no timings were found across the analyzed runs", () => {
    const { container } = renderView({
      builds: [withTimings, postMerge],
      results: [crpTimingResult({ buildId: withTimings.id, attempts: [] })],
    });
    expect(text(container)).toContain("No CRP-blame timings found");
    expect(text(container)).toContain("No recorded timings were found in 2");
    expect(queryAll(".chart-stub")).toHaveLength(0);
    expect(queryAll(".pf-v6-c-alert")).toHaveLength(0);
  });
});

describe("timing fetch errors", () => {
  it("lists each build whose timing artifact could not be read", () => {
    const { container } = renderView();
    const alert = query(".pf-v6-c-alert", container);
    expect(text(alert)).toContain(
      "Timing artifacts could not be fully read for 1 runs",
    );
    expect(text(alert)).toContain("Build 2097545731324776451: GCS 503");
  });
});

describe("timing metric selection", () => {
  it("lists the recorded sum first and the remaining metrics alphabetically", () => {
    renderView();
    expect(
      queryAll<HTMLOptionElement>("#crp-timing-metric option").map(
        (option) => option.textContent,
      ),
    ).toStrictEqual(["Recorded sum", "Chart", "LoadingBox"]);
    expect(picker("CRP timing").value).toBe("sum");
  });

  it("counts the runs with timings and the recorded attempts", () => {
    const { container } = renderView();
    expect(text(container)).toContain(
      "2 of 4 runs have timings · 3 recorded attempts",
    );
  });

  it("falls back to the first metric when the recorded sum is absent", () => {
    const { container } = renderView({
      builds: [withTimings],
      results: [
        crpTimingResult({
          buildId: withTimings.id,
          attempts: [
            crpAttempt({ loads: [[{ name: "LoadingBox", duration: 12 }]] }),
          ],
        }),
      ],
    });
    expect(picker("CRP timing").value).toBe("LoadingBox");
    expect(text(container)).toContain("Showing 1 of 1 runs.");
  });

  it("re-summarises the repeated loads for the chosen metric", () => {
    const { container } = renderView();
    change(picker("CRP timing"), "LoadingBox");
    expect(picker("CRP timing").value).toBe("LoadingBox");
    expect(text(container)).toContain(
      "This attempt has no measurements for the selected timing.",
    );
    expect(shareEnabled("Share repeated loads graph")).toBe(false);
    expect(shareEnabled("Share mean duration graph")).toBe(false);
  });
});

describe("mean duration trend", () => {
  it("renders both charts once their container reports a width", () => {
    renderView();
    expect(queryAll(".chart-stub")).toHaveLength(0);
    resizeCharts(640);
    const charts = queryAll(".chart-stub");
    expect(charts).toHaveLength(2);
    expect(charts[0].dataset.width).toBe("640");
    expect(charts[0].dataset.height).toBe("340");
    expect(byLabel("Mean sum duration across runs").children).toHaveLength(1);
    expect(byLabel("sum duration per repeated load").children).toHaveLength(1);
  });

  it("drops the runs without measurements when the checkbox is ticked", () => {
    const { container } = renderView();
    expect(text(container)).toContain("Showing 4 of 4 runs.");
    click(query("#crp-hide-runs-without-timings"));
    expect(text(container)).toContain("Showing 2 of 4 runs.");
  });

  it("offers no trend share URL when no job is in scope", () => {
    renderView(fullAnalysis, []);
    expect(shareEnabled("Share mean duration graph")).toBe(false);
  });

  it("offers a trend share URL once a job and measurements are in scope", () => {
    renderView();
    expect(shareEnabled("Share mean duration graph")).toBe(true);
  });
});

describe("repeated load inspection", () => {
  it("defaults to the newest run with timings and its latest attempt", () => {
    const { container } = renderView();
    expect(picker("CRP run").value).toBe(postMerge.id);
    expect(
      queryAll<HTMLOptionElement>("#crp-run option").map(
        (option) => option.textContent,
      ),
    ).toStrictEqual([
      expect.stringContaining(`PR — · main · ${postMerge.id}`),
      expect.stringContaining(`PR 17149 · main · ${withTimings.id}`),
    ]);
    expect(text(container)).toContain(
      "Mean 500.0 ms · Min 500.0 ms · Max 500.0 ms · 1 loads",
    );
    // No PR number: the share URL falls back to the object prefix segment.
    expect(shareEnabled("Share repeated loads graph")).toBe(true);
  });

  it("switches to another run and resets the attempt to the latest", () => {
    const { container } = renderView();
    change(picker("CRP run"), withTimings.id);
    expect(picker("CRP attempt").value).toBe("1");
    expect(
      queryAll<HTMLOptionElement>("#crp-attempt option").map(
        (option) => option.textContent,
      ),
    ).toStrictEqual(["Original attempt", "Retry 1"]);
    expect(text(container)).toContain(
      "Mean 300.0 ms · Min 300.0 ms · Max 300.0 ms · 1 loads",
    );
    expect(shareEnabled("Share repeated loads graph")).toBe(true);
  });

  it("switches to an earlier attempt and links its source JSON", () => {
    const { container } = renderView();
    change(picker("CRP run"), withTimings.id);
    change(picker("CRP attempt"), "0");
    expect(text(container)).toContain(
      "Mean 150.0 ms · Min 100.0 ms · Max 200.0 ms · 2 loads",
    );
    expect(query("a", container).getAttribute("href")).toBe(
      "https://gcs.ci.openshift.org/gcs/test-platform-results-public/artifacts/e2e-gcp-console/crp-blame/attempt-0.json",
    );
  });

  it("adds repeated occurrences within a load and dashes absent metrics", () => {
    renderView();
    change(picker("CRP run"), withTimings.id);
    change(picker("CRP attempt"), "0");
    expect(queryAll("thead th").map((th) => text(th))).toStrictEqual([
      "Timing",
      "Load 1",
      "Load 2",
    ]);
    expect(measurementRows()).toStrictEqual([
      ["sum", "100.0 ms", "200.0 ms"],
      ["Chart", "—", "25.0 ms"],
      ["LoadingBox", "50.0 ms", "—"],
    ]);
  });
});
