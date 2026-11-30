// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  byText,
  click,
  query,
  render,
  text,
  unmountAll,
} from "@/testing/render";
import { LoadProgress } from "./LoadProgress";

afterEach(() => {
  unmountAll();
});

const noop = (): void => {};

describe("analysis progress readout", () => {
  it("rounds the completed share of the total", () => {
    const { container } = render(
      <LoadProgress done={3} total={8} onCancel={noop} />,
    );
    expect(text(container)).toContain("Analyzing 3 / 8 builds…");
    expect(
      query('[role="progressbar"]', container).getAttribute("aria-valuenow"),
    ).toBe("38");
  });

  it("reports 0% instead of NaN when nothing is queued", () => {
    const { container } = render(
      <LoadProgress done={0} total={0} onCancel={noop} />,
    );
    expect(text(container)).toContain("Analyzing 0 / 0 builds…");
    expect(text(container)).not.toContain("NaN");
    expect(
      query('[role="progressbar"]', container).getAttribute("aria-valuenow"),
    ).toBe("0");
  });
});

describe("cancelling an in-flight analysis", () => {
  it("calls back when the Cancel button is pressed", () => {
    const onCancel = vi.fn<() => void>();
    const { container } = render(
      <LoadProgress done={1} total={4} onCancel={onCancel} />,
    );
    click(byText("Cancel", "button", container));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
