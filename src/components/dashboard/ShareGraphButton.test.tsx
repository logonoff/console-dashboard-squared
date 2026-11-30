// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  byLabel,
  click,
  flushAsync,
  query,
  queryAll,
  render,
  text,
  unmountAll,
} from "@/testing/render";
import { ShareGraphButton } from "./ShareGraphButton";

const GRAPH_PATH = "/api/crp-timings/graph?job=e2e-gcp-console&days=7";
const OTHER_PATH = "/api/crp-timings/graph?job=e2e-cypress&days=7";

function stubClipboard(writeText: (value: string) => Promise<void>): void {
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
}

afterEach(() => {
  unmountAll();
  Reflect.deleteProperty(navigator, "clipboard");
});

describe("sharing the timing graph URL", () => {
  it("copies the path resolved against the page origin", async () => {
    const writeText = vi.fn<(value: string) => Promise<void>>(() =>
      Promise.resolve(),
    );
    stubClipboard(writeText);
    const { container } = render(
      <ShareGraphButton path={GRAPH_PATH} label="Share trend graph" />,
    );

    click(byLabel("Share trend graph", container));
    await flushAsync();

    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith(
      `${window.location.origin}${GRAPH_PATH}`,
    );
    expect(text(query("output", container))).toBe("URL copied");
    expect(queryAll("input", container)).toHaveLength(0);
  });

  it("falls back to a copyable field when the clipboard write fails", async () => {
    stubClipboard(() => Promise.reject(new Error("denied")));
    const { container } = render(
      <ShareGraphButton path={GRAPH_PATH} label="Share trend graph" />,
    );

    click(byLabel("Share trend graph", container));
    await flushAsync();

    expect(text(query("output", container))).toBe(
      "Could not copy. Copy the URL below.",
    );
    const input = query("input", container) as HTMLInputElement;
    expect(input.value).toBe(`${window.location.origin}${GRAPH_PATH}`);
    expect(byLabel("Share trend graph URL", container).isConnected).toBe(true);
  });

  it("drops stale feedback when the graph path changes", async () => {
    stubClipboard(() => Promise.reject(new Error("denied")));
    const { container, rerender } = render(
      <ShareGraphButton path={GRAPH_PATH} label="Share trend graph" />,
    );
    click(byLabel("Share trend graph", container));
    await flushAsync();
    expect(queryAll("input", container)).toHaveLength(1);

    rerender(<ShareGraphButton path={OTHER_PATH} label="Share trend graph" />);

    expect(text(query("output", container))).toBe("");
    expect(queryAll("input", container)).toHaveLength(0);
  });

  it("disables the button and copies nothing without a path", async () => {
    const writeText = vi.fn<(value: string) => Promise<void>>(() =>
      Promise.resolve(),
    );
    stubClipboard(writeText);
    const { container } = render(
      <ShareGraphButton path={null} label="Share trend graph" />,
    );

    const button = byLabel("Share trend graph", container);
    expect((button as HTMLButtonElement).disabled).toBe(true);
    click(button);
    await flushAsync();

    expect(writeText).not.toHaveBeenCalled();
    expect(text(query("output", container))).toBe("");
  });
});
