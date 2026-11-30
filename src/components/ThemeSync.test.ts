// @vitest-environment jsdom
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flush, render, unmountAll } from "@/testing/render";
import { THEME_BOOTSTRAP, ThemeSync } from "./ThemeSync";

const DARK = "(prefers-color-scheme: dark)";
const CONTRAST = "(prefers-contrast: more)";

const preference = { dark: false, contrast: false };
const listeners = new Map<string, Set<() => void>>();

const matchMediaStub = vi.fn<(query: string) => MediaQueryList>((query) => {
  const registered = listeners.get(query) ?? new Set<() => void>();
  listeners.set(query, registered);
  return {
    media: query,
    get matches() {
      return query === DARK ? preference.dark : preference.contrast;
    },
    addEventListener: (_type: string, handler: () => void) => {
      registered.add(handler);
    },
    removeEventListener: (_type: string, handler: () => void) => {
      registered.delete(handler);
    },
  } as unknown as MediaQueryList;
});

/** Notify every listener registered for `query`, the way the browser would. */
function emitChange(query: string): void {
  flush(() => {
    for (const handler of listeners.get(query) ?? []) {
      handler();
    }
  });
}

const classes = (): string[] => [...document.documentElement.classList];

beforeEach(() => {
  preference.dark = false;
  preference.contrast = false;
  listeners.clear();
  document.documentElement.className = "";
  matchMediaStub.mockClear();
  vi.stubGlobal("matchMedia", matchMediaStub);
});

afterEach(() => {
  unmountAll();
  vi.unstubAllGlobals();
});

describe("pre-paint theme bootstrap script", () => {
  it("is a self-invoking script that toggles all three theme classes", () => {
    expect(THEME_BOOTSTRAP.startsWith("(function(){")).toBe(true);
    expect(THEME_BOOTSTRAP.trimEnd().endsWith("})();")).toBe(true);
    expect(THEME_BOOTSTRAP).toContain(DARK);
    expect(THEME_BOOTSTRAP).toContain(CONTRAST);
    expect(THEME_BOOTSTRAP).toContain("cl.toggle('pf-v6-theme-dark', dark)");
    expect(THEME_BOOTSTRAP).toContain("cl.toggle('pf-v6-theme-light', !dark)");
    expect(THEME_BOOTSTRAP).toContain(
      "cl.toggle('pf-v6-theme-contrast', contrast)",
    );
  });
});

describe("theme class synchronisation with the OS preference", () => {
  it("renders nothing and applies the light classes on mount", () => {
    const { container } = render(createElement(ThemeSync));

    expect(container.innerHTML).toBe("");
    expect(classes()).toContain("pf-v6-theme-light");
    expect(classes()).not.toContain("pf-v6-theme-dark");
    expect(classes()).not.toContain("pf-v6-theme-contrast");
  });

  it("applies the dark classes when the colour-scheme preference is dark on mount", () => {
    preference.dark = true;
    render(createElement(ThemeSync));

    expect(classes()).toContain("pf-v6-theme-dark");
    expect(classes()).not.toContain("pf-v6-theme-light");
  });

  it("switches the classes when the colour-scheme query changes", () => {
    render(createElement(ThemeSync));
    expect(classes()).toContain("pf-v6-theme-light");

    preference.dark = true;
    emitChange(DARK);

    expect(classes()).toContain("pf-v6-theme-dark");
    expect(classes()).not.toContain("pf-v6-theme-light");

    preference.dark = false;
    emitChange(DARK);

    expect(classes()).toContain("pf-v6-theme-light");
    expect(classes()).not.toContain("pf-v6-theme-dark");
  });

  it("adds and removes the contrast class when the contrast query changes", () => {
    render(createElement(ThemeSync));
    expect(classes()).not.toContain("pf-v6-theme-contrast");

    preference.contrast = true;
    emitChange(CONTRAST);
    expect(classes()).toContain("pf-v6-theme-contrast");

    preference.contrast = false;
    emitChange(CONTRAST);
    expect(classes()).not.toContain("pf-v6-theme-contrast");
  });

  it("stops listening once unmounted", () => {
    const view = render(createElement(ThemeSync));
    expect(listeners.get(DARK)?.size).toBe(1);
    expect(listeners.get(CONTRAST)?.size).toBe(1);

    view.unmount();

    expect(listeners.get(DARK)?.size).toBe(0);
    expect(listeners.get(CONTRAST)?.size).toBe(0);

    preference.dark = true;
    emitChange(DARK);
    expect(classes()).toContain("pf-v6-theme-light");
    expect(classes()).not.toContain("pf-v6-theme-dark");
  });
});
