import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Cache } from "@/lib/cache";
import { keys, TTL } from "@/lib/cache/keys";
import { fetchCatalog } from "@/lib/ci/catalog";
import type { BranchEntry } from "@/lib/ci/types";
import { GET } from "./route";

const cache = vi.hoisted(() => ({
  get: vi.fn<(key: string) => Promise<unknown>>(),
  set: vi.fn<(key: string, value: unknown, ttl: unknown) => Promise<void>>(),
  getOrLoad:
    vi.fn<
      (
        key: unknown,
        ttl: unknown,
        load: () => unknown,
        opts?: unknown,
      ) => Promise<unknown>
    >(),
}));
vi.mock(import("@/lib/cache"), () => ({
  getCache: () => cache as unknown as Cache,
}));
vi.mock(import("@/lib/ci/catalog"), () => ({
  fetchCatalog: vi.fn<typeof fetchCatalog>(),
}));

const branches: BranchEntry[] = [
  {
    id: "main",
    jobs: [
      {
        name: "pull-ci-openshift-console-main-e2e-gcp-console",
        branch: "main",
        suffix: "e2e-gcp-console",
        lastRunIso: "2026-11-24T10:00:00.000Z",
      },
    ],
  },
  { id: "release-5.1", jobs: [] },
];

function request(query = "repo=openshift%2Fconsole"): Request {
  return new Request(`http://localhost/api/branches?${query}`);
}

beforeEach(() => {
  vi.resetAllMocks();
  cache.getOrLoad.mockImplementation(
    (_key: unknown, _ttl: unknown, load: () => unknown) =>
      Promise.resolve(load()),
  );
  vi.mocked(fetchCatalog).mockResolvedValue(branches);
});

describe("branches API repo validation", () => {
  it.each(["constructor", "__proto__", "toString", "openshift/missing"])(
    "rejects the unknown repo %j with 400",
    async (repo) => {
      const res = await GET(request(`repo=${encodeURIComponent(repo)}`));

      expect(res.status).toBe(400);
      await expect(res.json()).resolves.toStrictEqual({
        error: `Unknown repo "${repo}"`,
      });
      expect(fetchCatalog).not.toHaveBeenCalled();
    },
  );

  it("rejects an absent repo param", async () => {
    const res = await GET(request(""));

    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toStrictEqual({
      error: 'Unknown repo ""',
    });
  });
});

describe("branches API catalog listing", () => {
  it("returns the catalog branches with a generation timestamp", async () => {
    const res = await GET(request());

    expect(res.status).toBe(200);
    const payload = (await res.json()) as {
      branches: BranchEntry[];
      generatedAtIso: string;
    };
    expect(payload.branches).toStrictEqual(branches);
    expect(Number.isNaN(Date.parse(payload.generatedAtIso))).toBe(false);
    expect(cache.getOrLoad).toHaveBeenCalledWith(
      keys.catalog("openshift/console"),
      TTL.CATALOG,
      expect.any(Function),
      { force: false },
    );
  });

  it("bypasses the catalog cache when force=1", async () => {
    await GET(request("repo=openshift%2Fconsole&force=1"));

    expect(cache.getOrLoad).toHaveBeenCalledWith(
      expect.any(String),
      expect.anything(),
      expect.any(Function),
      { force: true },
    );
  });

  it.each(["0", "true", "yes", ""])(
    "treats force=%j as a normal cached read",
    async (force) => {
      await GET(request(`repo=openshift%2Fconsole&force=${force}`));

      expect(cache.getOrLoad).toHaveBeenCalledWith(
        expect.any(String),
        expect.anything(),
        expect.any(Function),
        { force: false },
      );
    },
  );

  it("answers 502 when the catalog fetch fails", async () => {
    vi.mocked(fetchCatalog).mockRejectedValue(new Error("GCS unavailable"));

    const res = await GET(request());

    expect(res.status).toBe(502);
    await expect(res.json()).resolves.toStrictEqual({
      error: "GCS unavailable",
    });
  });

  it("answers 502 when the catalog fetch rejects with a non-Error", async () => {
    cache.getOrLoad.mockRejectedValue("catalog exploded");

    const res = await GET(request());

    expect(res.status).toBe(502);
    await expect(res.json()).resolves.toStrictEqual({
      error: "catalog exploded",
    });
  });
});
