/**
 * Global vitest setup. jsdom implements neither ResizeObserver nor
 * IntersectionObserver, which several PatternFly components construct on mount.
 * The stubs below are installed on the global scope only when it is missing
 * them, so node-environment test files are unaffected.
 */

const noop = (): void => {};

const StubObserver = function StubObserver() {
  return {
    observe: noop,
    unobserve: noop,
    disconnect: noop,
    takeRecords: () => [],
    root: null,
    rootMargin: "",
    thresholds: [],
  };
} as unknown as typeof ResizeObserver;

/** Install the observer stubs jsdom lacks. Idempotent. */
export function installBrowserStubs(): void {
  const scope = globalThis as unknown as Record<string, unknown>;
  scope.ResizeObserver ??= StubObserver;
  scope.IntersectionObserver ??= StubObserver;
}

installBrowserStubs();
