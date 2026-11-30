import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Cache } from "@/lib/cache";
import { keys, TTL } from "@/lib/cache/keys";
import { build as buildFixture, runResult } from "@/testing/fixtures";
import { analyzeBuild } from "./analyze";
import { isCacheableRun, loadRunResult } from "./runService";

const cache = vi.hoisted(() => ({
  get: vi.fn<(key: string) => Promise<unknown>>(),
  set: vi.fn<(key: string, value: unknown, ttl: unknown) => Promise<void>>(),
}));
vi.mock(import("@/lib/cache"), () => ({
  getCache: () => cache as unknown as Cache,
}));
vi.mock(import("./analyze"), () => ({
  analyzeBuild: vi.fn<typeof analyzeBuild>(),
}));

const target = buildFixture();
const key = keys.runResult(target.id);

beforeEach(() => {
  vi.resetAllMocks();
  cache.set.mockResolvedValue();
  vi.mocked(analyzeBuild).mockResolvedValue(runResult());
});

describe("which run results may be cached forever", () => {
  it.each([
    {
      label: "an analyzed SUCCESS run",
      run: runResult({ prowResult: "SUCCESS" }),
    },
    { label: "an analyzed FAILURE run", run: runResult() },
    {
      label: "a finished run with no junit",
      run: runResult({ status: "no-artifact", suites: [] }),
    },
    {
      label: "an aborted run excluded from analysis",
      run: runResult({
        prowResult: "ABORTED",
        status: "excluded",
        suites: [],
      }),
    },
    {
      label: "an analyzed run whose QE-agent fetch failed",
      run: runResult({ qeAgentError: "manifest is not JSON" }),
    },
  ])("caches $label", ({ run }) => {
    expect(isCacheableRun(run)).toBe(true);
  });

  it.each([
    {
      label: "a run that is still in flight",
      run: runResult({ prowResult: "PENDING", status: "excluded", suites: [] }),
    },
    {
      label: "a run whose listing failed",
      run: runResult({ error: "GCS: HTTP 503", status: "error", suites: [] }),
    },
    {
      label: "a run reported as errored without a message",
      run: runResult({ status: "error", suites: [] }),
    },
    {
      label: "a SUCCESS run truncated by one unreadable junit file",
      run: runResult({ error: "Error: GCS: HTTP 503", prowResult: "SUCCESS" }),
    },
    {
      label: "a finished run with no junit truncated by an error",
      run: runResult({
        error: "Error: GCS: HTTP 503",
        status: "no-artifact",
        suites: [],
      }),
    },
  ])("refuses to cache $label", ({ run }) => {
    expect(isCacheableRun(run)).toBe(false);
  });
});

describe("loading a run result through the immutable cache", () => {
  it("returns the cached result without re-analyzing the build", async () => {
    const cached = runResult({ buildId: target.id });
    cache.get.mockResolvedValue(cached);
    await expect(loadRunResult(target)).resolves.toStrictEqual(cached);
    expect(cache.get).toHaveBeenCalledWith(key);
    expect(analyzeBuild).not.toHaveBeenCalled();
    expect(cache.set).not.toHaveBeenCalled();
  });

  it("analyzes and stores the result on a cache miss", async () => {
    const fresh = runResult({ buildId: target.id });
    vi.mocked(analyzeBuild).mockResolvedValue(fresh);
    await expect(loadRunResult(target)).resolves.toStrictEqual(fresh);
    expect(analyzeBuild).toHaveBeenCalledWith(target);
    expect(cache.set).toHaveBeenCalledWith(key, fresh, TTL.IMMUTABLE);
  });

  it("bypasses the cache read when the caller forces a refresh", async () => {
    const fresh = runResult({ buildId: target.id });
    cache.get.mockResolvedValue(runResult({ suites: [] }));
    vi.mocked(analyzeBuild).mockResolvedValue(fresh);
    await expect(loadRunResult(target, true)).resolves.toStrictEqual(fresh);
    expect(cache.get).not.toHaveBeenCalled();
    expect(cache.set).toHaveBeenCalledWith(key, fresh, TTL.IMMUTABLE);
  });

  it("returns an errored run without pinning it to the cache", async () => {
    const failed = runResult({
      error: "GCS: HTTP 503",
      status: "error",
      suites: [],
    });
    vi.mocked(analyzeBuild).mockResolvedValue(failed);
    await expect(loadRunResult(target)).resolves.toStrictEqual(failed);
    expect(cache.set).not.toHaveBeenCalled();
  });
});
