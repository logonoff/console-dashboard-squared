// @vitest-environment jsdom
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { AppShell } from "@/components/AppShell";
import { THEME_BOOTSTRAP, ThemeSync } from "@/components/ThemeSync";
import RootLayout, { metadata } from "./layout";

interface ElementNode {
  type: unknown;
  props: Record<string, unknown>;
}

const node = (value: unknown): ElementNode => value as ElementNode;

const childrenOf = (value: unknown): unknown[] => {
  const kids = node(value).props.children;
  return Array.isArray(kids) ? kids : [kids];
};

const pageContent = <main id="page-body">page content</main>;

const layout = (children: ReactNode = pageContent): ElementNode =>
  node(RootLayout({ children, params: Promise.resolve({}) }));

describe("root layout metadata", () => {
  it("declares the document title and description", () => {
    expect(metadata).toStrictEqual({
      title: "Dashboard²",
      description: "OpenShift Console CI failure heatmap",
    });
  });
});

describe("root layout element tree", () => {
  it("renders an html element that opts out of hydration warnings", () => {
    const html = layout();

    expect(html.type).toBe("html");
    expect(html.props.lang).toBe("en");
    expect(html.props.className).toBe("pf-v6-theme-glass");
    expect(html.props.suppressHydrationWarning).toBe(true);
  });

  it("inlines the theme bootstrap script before anything else in the body", () => {
    const [body] = childrenOf(layout());
    expect(node(body).type).toBe("body");

    const [script] = childrenOf(body);
    expect(node(script).type).toBe("script");
    expect(node(script).props.dangerouslySetInnerHTML).toStrictEqual({
      __html: THEME_BOOTSTRAP,
    });
  });

  it("mounts ThemeSync and wraps the page children in the AppShell", () => {
    const [body] = childrenOf(layout());
    const [, themeSync, appShell] = childrenOf(body);

    expect(node(themeSync).type).toBe(ThemeSync);
    expect(node(appShell).type).toBe(AppShell);
    expect(node(appShell).props.children).toBe(pageContent);
  });
});
