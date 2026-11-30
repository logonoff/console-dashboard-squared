import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Cache } from "@/lib/cache";
import { keys, TTL } from "@/lib/cache/keys";
import { resolveDevVersion } from "@/lib/ci/devVersion";
import type { DevVersionResult } from "@/lib/ci/types";
import { GET } from "./route";

const cache = vi.hoisted(() => ({
  get: vi.fn<(key: string) => Promise<unknown>>(),
  set: vi.fn<(key: string, value: unknown, ttl: unknown) => Promise<void>>(),
  getOrLoad:
    vi.fn<
      (key: unknown, ttl: unknown, load: () => unknown) => Promise<unknown>
    >(),
}));
vi.mock(import("@/lib/cache"), () => ({
  getCache: () => cache as unknown as Cache,
}));
vi.mock(import("@/lib/ci/devVersion"), () => ({
  resolveDevVersion: vi.fn<typeof resolveDevVersion>(),
}));

const devVersion: DevVersionResult = {
  version: "5.1",
  jiraVersion: "5.1.0",
  sourceBranch: "release-5.1",
  resolvedVia: "sha",
};

function request(query = "repo=openshift%2Fconsole"): Request {
  return new Request(`http://localhost/api/dev-version?${query}`);
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  cache.getOrLoad.mockImplementation(
    (_key: unknown, _ttl: unknown, load: () => unknown) =>
      Promise.resolve(load()),
  );
  vi.mocked(resolveDevVersion).mockResolvedValue(devVersion);
});

describe("dev-version API repo validation", () => {
  it.each(["constructor", "__proto__", "toString", "openshift/missing"])(
    "rejects the unknown repo %j with 400",
    async (repo) => {
      const res = await GET(request(`repo=${encodeURIComponent(repo)}`));

      expect(res.status).toBe(400);
      await expect(res.json()).resolves.toStrictEqual({
        error: `Unknown repo "${repo}"`,
      });
      expect(resolveDevVersion).not.toHaveBeenCalled();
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

describe("dev-version API resolution", () => {
  it("returns the resolved in-development version", async () => {
    const res = await GET(request());

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toStrictEqual(devVersion);
    expect(cache.getOrLoad).toHaveBeenCalledWith(
      keys.devVersion("openshift/console"),
      TTL.DEV_VERSION,
      expect.any(Function),
    );
  });

  it("degrades to an unavailable result when GitHub resolution fails", async () => {
    vi.mocked(resolveDevVersion).mockRejectedValue(
      new Error("GitHub rate limited"),
    );

    const res = await GET(request());

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toStrictEqual({
      version: "",
      jiraVersion: "",
      sourceBranch: "",
      resolvedVia: "unavailable",
      error: "GitHub rate limited",
    });
  });

  it("degrades when the resolution rejects with a non-Error", async () => {
    cache.getOrLoad.mockRejectedValue("github exploded");

    const res = await GET(request());

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      resolvedVia: "unavailable",
      error: "github exploded",
    });
  });
});
