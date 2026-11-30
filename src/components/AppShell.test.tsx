// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { query, render, text, unmountAll } from "@/testing/render";
import { AppShell } from "./AppShell";

afterEach(() => {
  unmountAll();
});

describe("application shell wrapper", () => {
  it("renders its children inside a PatternFly page", () => {
    const { container } = render(
      <AppShell>
        <p>dashboard body</p>
      </AppShell>,
    );

    const page = query(".pf-v6-c-page", container);
    expect(text(page)).toContain("dashboard body");
    expect(query("p", container).textContent).toBe("dashboard body");
  });

  it("renders no sidebar", () => {
    const { container } = render(
      <AppShell>
        <span>only content</span>
      </AppShell>,
    );

    expect(container.querySelector(".pf-v6-c-page__sidebar")).toBeNull();
  });
});
