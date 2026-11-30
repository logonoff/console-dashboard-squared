/**
 * Minimal render harness for unit-testing client hooks and components without
 * @testing-library. Each test file using this must opt into jsdom via a
 * `// @vitest-environment jsdom` docblock.
 */

import { act, createElement } from "react";
import type { ReactElement, ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const mounted: { root: Root; container: HTMLElement }[] = [];

/** Render a hook into a detached jsdom root and expose its latest value. */
export function renderHook<T>(hook: () => T): { current: T } {
  const result = { current: undefined as T };
  function Probe(): ReactNode {
    result.current = hook();
    return null;
  }
  const container = document.createElement("div");
  const root = createRoot(container);
  mounted.push({ root, container });
  act(() => {
    root.render(createElement(Probe));
  });
  return result;
}

export interface RenderResult {
  container: HTMLElement;
  rerender: (element: ReactElement) => void;
  unmount: () => void;
}

/**
 * Render an element into a container attached to `document.body` so that
 * portalled PatternFly content (tooltips, menus, modals) is queryable.
 */
export function render(element: ReactElement): RenderResult {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const entry = { root, container };
  mounted.push(entry);
  act(() => {
    root.render(element);
  });
  return {
    container,
    rerender(next: ReactElement) {
      act(() => {
        root.render(next);
      });
    },
    unmount() {
      const index = mounted.indexOf(entry);
      if (index !== -1) {
        mounted.splice(index, 1);
      }
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

/** Unmount every root created by `render`/`renderHook`; call from afterEach. */
export function unmountAll(): void {
  for (const { root, container } of mounted.splice(0)) {
    act(() => {
      root.unmount();
    });
    container.remove();
  }
}

const noop = (): void => {};

/** Run `fn` inside `act` so React flushes effects and state updates. */
export function flush(fn: () => void): void {
  act(fn);
}

/** Await `fn` inside `act` so pending microtask state updates are flushed. */
export async function flushAsync(
  fn: () => void | Promise<void> = noop,
): Promise<void> {
  await act(async () => {
    await fn();
  });
}

const normalize = (value: string | null): string =>
  (value ?? "").replaceAll(/\s+/gu, " ").trim();

/** Every element under `root` matching `selector`. */
export function queryAll<T extends Element = HTMLElement>(
  selector: string,
  root: ParentNode = document.body,
): T[] {
  return [...root.querySelectorAll<T>(selector)];
}

/** The single element under `root` matching `selector`; throws unless exactly one matches. */
export function query(
  selector: string,
  root: ParentNode = document.body,
): HTMLElement {
  const matches = queryAll(selector, root);
  if (matches.length !== 1) {
    throw new Error(
      `Expected exactly 1 element matching ${selector}, found ${matches.length}`,
    );
  }
  return matches[0];
}

/** Elements matching `selector` whose collapsed text content equals `needle`. */
export function queryAllByText(
  needle: string,
  selector = "*",
  root: ParentNode = document.body,
): HTMLElement[] {
  return queryAll(selector, root).filter(
    (element) => normalize(element.textContent) === needle,
  );
}

/** The innermost element whose collapsed text content equals `needle`. */
export function byText(
  needle: string,
  selector = "*",
  root: ParentNode = document.body,
): HTMLElement {
  const matches = queryAllByText(needle, selector, root);
  const innermost = matches.filter(
    (element) =>
      !matches.some((other) => other !== element && element.contains(other)),
  );
  if (innermost.length === 0) {
    throw new Error(`No element with text ${JSON.stringify(needle)}`);
  }
  return innermost[0];
}

/** The single element whose accessible name (aria-label) is `label`. */
export function byLabel(
  label: string,
  root: ParentNode = document.body,
): HTMLElement {
  return query(`[aria-label="${CSS.escape(label)}"]`, root);
}

/** Collapsed text content of `root`. */
export function text(root: ParentNode = document.body): string {
  return normalize((root as HTMLElement).textContent);
}

/** Dispatch a bubbling click inside `act`. */
export function click(element: Element): void {
  act(() => {
    element.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true }),
    );
  });
}

/** Dispatch a bubbling keydown inside `act`. */
export function keyDown(element: Element, key: string): void {
  act(() => {
    element.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
    );
  });
}

function setNativeValue(element: HTMLElement, value: string): void {
  const prototype = Object.getPrototypeOf(element) as object;
  const descriptor = Object.getOwnPropertyDescriptor(prototype, "value");
  descriptor?.set?.call(element, value);
}

/** Set an input/textarea/select value the way React's synthetic onChange expects. */
export function change(
  element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  value: string,
): void {
  act(() => {
    setNativeValue(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
