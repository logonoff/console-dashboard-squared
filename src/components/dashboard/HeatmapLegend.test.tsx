// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { queryAll, render, text, unmountAll } from "@/testing/render";
import { HeatmapLegend } from "./HeatmapLegend";

afterEach(() => {
  unmountAll();
});

const BUCKETS = [
  "Failed",
  "Flaked",
  "Passed",
  "Skipped",
  "Not in junit",
  "No data",
];

describe("heatmap legend buckets", () => {
  it("labels every bucket in order", () => {
    const { container } = render(<HeatmapLegend />);
    const items = queryAll("div > span", container).map((item) => text(item));
    expect(items).toStrictEqual(BUCKETS);
  });

  it("shows one swatch per bucket, each with its own class", () => {
    const { container } = render(<HeatmapLegend />);
    const swatches = queryAll("span > span", container);
    expect(swatches).toHaveLength(BUCKETS.length);
    expect(new Set(swatches.map((s) => s.className)).size).toBe(BUCKETS.length);
  });
});
