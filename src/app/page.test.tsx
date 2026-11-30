// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { DashboardClient } from "@/components/dashboard/DashboardClient";
import { render, text, unmountAll } from "@/testing/render";
import Home, { metadata } from "./page";

vi.mock(import("@/components/dashboard/DashboardClient"), () => ({
  DashboardClient: () => <p>dashboard mounted</p>,
}));

afterEach(() => {
  unmountAll();
});

describe("home page metadata", () => {
  it("declares the page title", () => {
    expect(metadata).toStrictEqual({ title: "CI Watcher" });
  });
});

describe("home page element tree", () => {
  it("returns the dashboard client element with no props", () => {
    const element = Home();

    expect(element.type).toBe(DashboardClient);
    expect(element.props).toStrictEqual({});
  });

  it("mounts the dashboard when rendered", () => {
    const { container } = render(Home());

    expect(text(container)).toBe("dashboard mounted");
  });
});
