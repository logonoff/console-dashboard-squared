// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CellState } from "@/lib/ci/types";
import { click, query, render, unmountAll } from "@/testing/render";
import { HeatmapCell } from "./HeatmapCell";

afterEach(() => {
  unmountAll();
});

const STATE_LABELS: [CellState, string][] = [
  ["fail", "failed"],
  ["flake", "flaked"],
  ["pass", "passed"],
  ["skip", "skipped (all)"],
  ["absent", "not in junit"],
  ["nodata", "no data"],
];

describe("heatmap cell states", () => {
  it.each(STATE_LABELS)(
    "describes the %s state in the accessible name and tooltip text",
    (state, label) => {
      const { container } = render(
        <HeatmapCell state={state} label="other-routes.spec.ts — build 42" />,
      );
      expect(query("button", container).getAttribute("aria-label")).toBe(
        `other-routes.spec.ts — build 42 — ${label}`,
      );
    },
  );

  it("paints every state with its own class", () => {
    const classes = STATE_LABELS.map(([state]) => {
      const { container } = render(
        <HeatmapCell state={state} label="other-routes.spec.ts" />,
      );
      return query("button", container).className;
    });
    expect(new Set(classes).size).toBe(STATE_LABELS.length);
  });
});

describe("heatmap cell click affordance", () => {
  it("invokes the callback and shows a pointer cursor when clickable", () => {
    const onClick = vi.fn<() => void>();
    const { container } = render(
      <HeatmapCell
        state="fail"
        label="other-routes.spec.ts"
        onClick={onClick}
      />,
    );
    const button = query("button", container);
    expect(button.style.cursor).toBe("pointer");
    click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("falls back to the default cursor without a callback", () => {
    const { container } = render(
      <HeatmapCell state="pass" label="other-routes.spec.ts" />,
    );
    const button = query("button", container);
    expect(button.style.cursor).toBe("default");
    click(button);
    expect(button.isConnected).toBe(true);
  });
});
