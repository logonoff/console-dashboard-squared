// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import type { Analysis } from "@/lib/ci/types";
import { analysis } from "@/testing/fixtures";
import { render, text, unmountAll } from "@/testing/render";
import { SummaryStrip } from "./SummaryStrip";

afterEach(() => {
  unmountAll();
});

const withCounts = (counts: Partial<Analysis["counts"]>): Analysis =>
  analysis({
    suites: [],
    counts: {
      total: 10,
      analyzed: 8,
      noArtifact: 0,
      excluded: 0,
      errored: 0,
      ...counts,
    },
  });

describe("SummaryStrip labels", () => {
  it("renders the window range, analyzed count and suite count", () => {
    const { container } = render(<SummaryStrip analysis={withCounts({})} />);
    expect(text(container)).toContain("Window: 14d (2026-11-10 → 2026-11-24)");
    expect(text(container)).toContain("8 analyzed");
    expect(text(container)).toContain("0 suites");
  });

  it("omits the optional labels when their counts are zero", () => {
    const { container } = render(<SummaryStrip analysis={withCounts({})} />);
    expect(text(container)).not.toContain("excluded");
    expect(text(container)).not.toContain("no artifacts");
    expect(text(container)).not.toContain("errors");
  });

  it("shows excluded, no-artifact and errored labels when non-zero", () => {
    const { container } = render(
      <SummaryStrip
        analysis={withCounts({ excluded: 2, noArtifact: 3, errored: 1 })}
      />,
    );
    expect(text(container)).toContain("2 excluded (pending/aborted)");
    expect(text(container)).toContain("3 no artifacts");
    expect(text(container)).toContain("1 errors");
  });
});
