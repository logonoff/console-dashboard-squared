import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Cache } from "./index";

type Loader = () => Promise<string>;

const CACHE_SYMBOL = Symbol.for("console-dashboard-squared.cache");
const globalSymbols = globalThis as unknown as Record<symbol, unknown>;

const tempRoots: string[] = [];

async function newRoot(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "cache-index-test-"));
  tempRoots.push(root);
  return root;
}

/**
 * Drops the globalThis-pinned singleton and re-imports the module so each test
 * gets its own counters, its own memory tier and its own cache directory.
 */
async function freshCache(cacheDir: string): Promise<Cache> {
  process.env.CI_CACHE_DIR = cacheDir;
  globalSymbols[CACHE_SYMBOL] = undefined;
  vi.resetModules();
  const { getCache } = await import("./index");
  return getCache();
}

/**
 * A cache whose FS tier disabled itself on the first write, so every operation
 * resolves on the microtask queue with no disk I/O to race against.
 */
async function cacheWithoutDisk(): Promise<Cache> {
  const root = await newRoot();
  const blocker = path.join(root, "blocker");
  await writeFile(blocker, "not a directory", "utf8");
  const cache = await freshCache(path.join(blocker, "cache"));
  await cache.set("warmup:1", 1, 1000);
  return cache;
}

/** Resolves after the microtask queue has drained completely. */
function flushMicrotasks(): Promise<void> {
  return new Promise<void>((resolve) => {
    setImmediate(resolve);
  });
}

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.resetModules();
  globalSymbols[CACHE_SYMBOL] = undefined;
  delete process.env.CI_CACHE_DIR;
  await Promise.all(
    tempRoots
      .splice(0)
      .map((root) => rm(root, { recursive: true, force: true })),
  );
});

describe("globalThis-pinned singleton", () => {
  it("hands back the same instance on every call", async () => {
    const cache = await freshCache(await newRoot());
    const { getCache } = await import("./index");

    expect(getCache()).toBe(cache);
  });

  it("survives a module re-evaluation, as HMR causes", async () => {
    const cache = await freshCache(await newRoot());
    await cache.set("reload:1", "kept", 60_000);

    vi.resetModules();
    const reloaded = await import("./index");

    expect(reloaded.getCache()).toBe(cache);
    await expect(reloaded.getCache().get("reload:1")).resolves.toBe("kept");
  });
});

describe("tiered reads", () => {
  it("serves a freshly written value from memory", async () => {
    const cache = await cacheWithoutDisk();

    await cache.set("catalog:v1:repo", { branches: ["main"] }, 60_000);

    await expect(cache.get("catalog:v1:repo")).resolves.toStrictEqual({
      branches: ["main"],
    });
    expect(cache.stats()).toMatchObject({ hits: 1, misses: 0 });
  });

  it("counts a key that was never written as a miss", async () => {
    const cache = await cacheWithoutDisk();

    await expect(cache.get("catalog:v1:absent")).resolves.toBeUndefined();

    expect(cache.stats()).toMatchObject({ hits: 0, misses: 1 });
  });

  it("falls through to the filesystem once memory evicts the entry", async () => {
    const cache = await freshCache(await newRoot());
    await cache.set("runresult:v3:target", "from-disk", 60_000);
    for (let i = 0; i < 500; i += 1) {
      await cache.set(`runresult:v3:filler-${i}`, i, 60_000);
    }

    await expect(cache.get("runresult:v3:target")).resolves.toBe("from-disk");

    expect(cache.stats()).toMatchObject({ hits: 1, misses: 0 });
  });
});

describe("expiry handling", () => {
  it("stops serving a value once its TTL has elapsed", async () => {
    const cache = await cacheWithoutDisk();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_700_000_000_000);
    await cache.set("runs:v1:job", ["build"], 120_000);

    await expect(cache.get("runs:v1:job")).resolves.toStrictEqual(["build"]);

    vi.setSystemTime(1_700_000_120_001);

    await expect(cache.get("runs:v1:job")).resolves.toBeUndefined();
    expect(cache.stats()).toMatchObject({ hits: 1, misses: 1 });
  });

  it("keeps an immutable entry no matter how far the clock moves", async () => {
    const cache = await cacheWithoutDisk();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_700_000_000_000);
    await cache.set("runresult:v3:1", { terminal: true }, "immutable");

    vi.setSystemTime(1_900_000_000_000);

    await expect(cache.get("runresult:v3:1")).resolves.toStrictEqual({
      terminal: true,
    });
  });

  it("writes an immutable entry to disk without an expiry", async () => {
    const root = await newRoot();
    const cache = await freshCache(root);
    await cache.set("runresult:v3:1", "forever", "immutable");

    vi.resetModules();
    const { FsTier } = await import("./fs");

    await expect(new FsTier().get("runresult:v3:1")).resolves.toStrictEqual({
      v: "forever",
      exp: null,
    });
  });
});

describe("load deduplication", () => {
  it("returns the cached value without calling the loader", async () => {
    const cache = await cacheWithoutDisk();
    await cache.set("catalog:v1:repo", "cached", 60_000);
    const load = vi.fn<Loader>(() => Promise.resolve("loaded"));

    await expect(
      cache.getOrLoad("catalog:v1:repo", 60_000, load),
    ).resolves.toBe("cached");

    expect(load).not.toHaveBeenCalled();
  });

  it("stores what the loader produced on a miss", async () => {
    const cache = await cacheWithoutDisk();
    const load = vi.fn<Loader>(() => Promise.resolve("loaded"));

    await expect(
      cache.getOrLoad("catalog:v1:repo", 60_000, load),
    ).resolves.toBe("loaded");
    await expect(cache.get("catalog:v1:repo")).resolves.toBe("loaded");

    expect(load).toHaveBeenCalledTimes(1);
  });

  it("lets a second caller join the load already in flight", async () => {
    const cache = await cacheWithoutDisk();
    let release!: (value: string) => void;
    let started!: () => void;
    const pending = new Promise<string>((resolve) => {
      release = resolve;
    });
    const loadStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const load = vi.fn<Loader>(() => {
      started();
      return pending;
    });
    const second = vi.fn<Loader>(() => Promise.resolve("never"));

    const first = cache.getOrLoad("catalog:v1:repo", 60_000, load);
    await loadStarted;
    const joined = cache.getOrLoad("catalog:v1:repo", 60_000, second);
    await flushMicrotasks();
    release("shared");

    await expect(first).resolves.toBe("shared");
    await expect(joined).resolves.toBe("shared");
    expect(load).toHaveBeenCalledTimes(1);
    expect(second).not.toHaveBeenCalled();
  });

  it("runs its own load when forced instead of joining one in flight", async () => {
    const cache = await cacheWithoutDisk();
    let release!: (value: string) => void;
    let started!: () => void;
    const pending = new Promise<string>((resolve) => {
      release = resolve;
    });
    const loadStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const stale = vi.fn<Loader>(() => {
      started();
      return pending;
    });
    const refresh = vi.fn<Loader>(() => Promise.resolve("refreshed"));

    const first = cache.getOrLoad("catalog:v1:repo", 60_000, stale);
    await loadStarted;

    await expect(
      cache.getOrLoad("catalog:v1:repo", 60_000, refresh, { force: true }),
    ).resolves.toBe("refreshed");

    expect(refresh).toHaveBeenCalledTimes(1);
    release("stale");
    await expect(first).resolves.toBe("stale");
    // The superseded load still returns its own value to its own caller, but
    // it must not write it: the point of the force was to replace that value.
    await expect(cache.get("catalog:v1:repo")).resolves.toBe("refreshed");
  });

  it("ignores the cached value when forced", async () => {
    const cache = await cacheWithoutDisk();
    await cache.set("catalog:v1:repo", "old", 60_000);
    const load = vi.fn<Loader>(() => Promise.resolve("new"));

    await expect(
      cache.getOrLoad("catalog:v1:repo", 60_000, load, { force: true }),
    ).resolves.toBe("new");
    await expect(cache.get("catalog:v1:repo")).resolves.toBe("new");
  });

  it("forgets a failed load so the next caller retries", async () => {
    const cache = await cacheWithoutDisk();
    const failing = vi.fn<Loader>(() =>
      Promise.reject(new Error("upstream exploded")),
    );
    const succeeding = vi.fn<Loader>(() => Promise.resolve("second attempt"));

    await expect(
      cache.getOrLoad("catalog:v1:repo", 60_000, failing),
    ).rejects.toThrow("upstream exploded");

    await expect(
      cache.getOrLoad("catalog:v1:repo", 60_000, succeeding),
    ).resolves.toBe("second attempt");
    expect(succeeding).toHaveBeenCalledTimes(1);
  });
});

describe("invalidation", () => {
  it("drops a single key from both tiers", async () => {
    const cache = await freshCache(await newRoot());
    await cache.set("runresult:v3:a", "a", "immutable");
    await cache.set("runresult:v3:b", "b", "immutable");

    await cache.invalidate("runresult:v3:a");

    await expect(cache.get("runresult:v3:a")).resolves.toBeUndefined();
    await expect(cache.get("runresult:v3:b")).resolves.toBe("b");
  });

  it("drops every key under a prefix from both tiers", async () => {
    const cache = await freshCache(await newRoot());
    await cache.set("runresult:v3:a", "a", "immutable");
    await cache.set("runresult:v3:b", "b", "immutable");
    await cache.set("runresult:v1:c", "c", "immutable");

    await cache.invalidatePrefix("runresult:v3:");

    await expect(cache.get("runresult:v3:a")).resolves.toBeUndefined();
    await expect(cache.get("runresult:v3:b")).resolves.toBeUndefined();
    await expect(cache.get("runresult:v1:c")).resolves.toBe("c");
  });
});

describe("reported statistics", () => {
  it("starts at zero with the filesystem tier available", async () => {
    const cache = await freshCache(await newRoot());

    expect(cache.stats()).toStrictEqual({
      hits: 0,
      misses: 0,
      fsEnabled: true,
    });
  });

  it("accumulates hits and misses across reads", async () => {
    const cache = await cacheWithoutDisk();
    await cache.set("catalog:v1:repo", 1, 60_000);

    await cache.get("catalog:v1:repo");
    await cache.get("catalog:v1:repo");
    await cache.get("catalog:v1:absent");

    expect(cache.stats()).toMatchObject({ hits: 2, misses: 1 });
  });

  it("reports the filesystem tier as unavailable once it disabled itself", async () => {
    const cache = await cacheWithoutDisk();

    expect(cache.stats().fsEnabled).toBe(false);
  });
});
