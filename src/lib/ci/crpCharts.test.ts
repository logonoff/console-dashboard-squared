import type { EChartsOption } from "echarts";
import { describe, expect, it } from "vitest";
import { build, crpAttempt, crpTimingResult } from "@/testing/fixtures";
import {
  crpChartRows,
  crpLoadOption,
  crpTrendOption,
  crpTrendRows,
  formatTimingMs,
  timingAttemptLabel,
  timingDateLabel,
} from "./crpCharts";
import { renderCrpSvg } from "./crpSvg";

const STARTED = "2026-10-13T13:45:40.000Z";

describe("timing value and label formatting", () => {
  it("renders an em dash for an absent measurement", () => {
    expect(formatTimingMs(null)).toBe("—");
    expect(formatTimingMs(12.345)).toBe("12.3 ms");
  });

  it("names the original attempt and its retries", () => {
    expect(timingAttemptLabel(0)).toBe("Original attempt");
    expect(timingAttemptLabel(2)).toBe("Retry 2");
  });

  it("formats the run date in a requested zone and in the local one", () => {
    const run = build({ startedIso: STARTED });
    expect(timingDateLabel(run, "UTC")).toBe("Oct 13, 01:45 PM");
    expect(timingDateLabel(run)).toMatch(/\d/);
  });
});

describe("chart row assembly", () => {
  it("keeps the highest retry whatever order the attempts arrive in", () => {
    const run = build();
    const rows = crpChartRows({
      builds: [run],
      results: [
        crpTimingResult({
          buildId: run.id,
          attempts: [crpAttempt({ retry: 2 }), crpAttempt({ retry: 1 })],
        }),
      ],
    });
    expect(rows[0].latest?.retry).toBe(2);
  });

  it("orders runs oldest first and leaves unmeasured runs empty", () => {
    const older = build({ id: "2111111111111111111", startedMs: 1 });
    const newer = build({ id: "2111111111111111112", startedMs: 2 });
    const rows = crpChartRows({ builds: [newer, older], results: [] });
    expect(rows.map((row) => row.build.id)).toStrictEqual([older.id, newer.id]);
    expect(rows[0].result).toBeUndefined();
    expect(rows[0].latest).toBeUndefined();
  });
});

function unmeasured() {
  const rows = crpChartRows({
    builds: [build({ prNumber: null, startedIso: STARTED })],
    results: [],
  });
  return crpTrendRows(rows, "sum", false);
}

describe("trend chart options", () => {
  it("keeps unmeasured runs as gaps and labels them", () => {
    const rows = unmeasured();
    expect(rows).toHaveLength(1);
    expect(rows[0].stats).toBeNull();

    const option = crpTrendOption(rows, "sum");
    expect(option.series).toMatchObject([
      {
        data: [
          {
            value: null,
            name: expect.stringContaining("PR — · main") as string,
          },
        ],
      },
    ]);
    expect(option.series).toMatchObject([
      { data: [{ name: expect.stringContaining("No timings") as string }] },
    ]);
  });

  it("adds zoom controls to the interactive dashboard chart", () => {
    const option = crpTrendOption(unmeasured(), "sum");
    expect(option.dataZoom).toHaveLength(2);
    expect(option.grid).toMatchObject({ bottom: 90 });
  });

  it("describes the measured range in the point label", () => {
    const run = build({ startedIso: STARTED });
    const attempt = crpAttempt({
      retry: 1,
      loads: [
        [{ name: "sum", duration: 100 }],
        [{ name: "sum", duration: 300 }],
      ],
    });
    const result = crpTimingResult({ buildId: run.id, attempts: [attempt] });
    const rows = crpTrendRows(
      crpChartRows({ builds: [run], results: [result] }),
      "sum",
      true,
    );
    const option = crpTrendOption(rows, "sum", { timeZone: "UTC" });
    expect(option.series).toMatchObject([
      {
        data: [
          {
            value: 200,
            name: expect.stringContaining(
              "Retry 1 · 2 loads\nRange: 100.0 ms – 300.0 ms",
            ) as string,
          },
        ],
      },
    ]);
  });
});

describe("repeated-load chart options", () => {
  it("renders an empty chart when the selected attempt is missing", () => {
    const option = crpLoadOption(undefined, "sum");
    expect(option.xAxis).toMatchObject({ data: [] });
    expect(option.series).toMatchObject([{ data: [] }]);
  });
});

describe("exported SVG rendering", () => {
  it("reads the first axis when the options carry axis arrays", () => {
    const option = crpLoadOption(crpAttempt(), "first-paint");
    const svg = renderCrpSvg(
      {
        ...option,
        xAxis: [option.xAxis],
        yAxis: [option.yAxis],
      } as EChartsOption,
      { width: 600, height: 300, title: "CRP-blame", subtitle: "one load" },
    );
    expect(svg.startsWith("<svg")).toBe(true);
    expect(svg).toContain("CRP-blame");
  });
});
