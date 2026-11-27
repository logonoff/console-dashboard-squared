/**
 * Minimal renderHook harness for unit-testing client hooks without
 * @testing-library. Each test file using this must opt into jsdom via
 * a `// @vitest-environment jsdom` docblock.
 */

import { act, createElement } from "react";
import type { ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];

/** Render a hook into a detached jsdom root and expose its latest value. */
export function renderHook<T>(hook: () => T): { current: T } {
  const result = { current: undefined as T };
  function Probe(): ReactNode {
    result.current = hook();
    return null;
  }
  const root = createRoot(document.createElement("div"));
  roots.push(root);
  act(() => {
    root.render(createElement(Probe));
  });
  return result;
}

/** Unmount every root created by renderHook; call from afterEach. */
export function unmountAll(): void {
  for (const root of roots.splice(0)) {
    act(() => {
      root.unmount();
    });
  }
}
