import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Cache } from "@/lib/cache";
import { keys, TTL } from "@/lib/cache/keys";
import { fetchCatalog } from "@/lib/ci/catalog";
import { fetchCrpTimings } from "@/lib/ci/crp";
import { POST } from "./route";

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
vi.mock(import("@/lib/ci/crp"), async (original) => ({
  ...(await original()),
  fetchCrpTimings: vi.fn<typeof fetchCrpTimings>(),
}));
vi.mock(import("@/lib/ci/catalog"), () => ({
  fetchCatalog: vi.fn<typeof fetchCatalog>(),
}));

const job = "pull-ci-openshift-console-main-e2e-gcp-console";
const build = {
  id: "2110003893407584256",
  result: "FAILURE",
  objectPrefix: `pr-logs/pull/openshift_console/17379/${job}/2110003893407584256/`,
};
const body = { repo: "openshift/console", job, builds: [build] };
const request = (data: unknown) =>
  new Request("http://localhost/api/crp-timings", {
    method: "POST",
    body: JSON.stringify(data),
  });

beforeEach(() => {
  vi.resetAllMocks();
  cache.getOrLoad.mockResolvedValue([{ id: "main", jobs: [{ name: job }] }]);
  vi.mocked(fetchCrpTimings).mockResolvedValue({
    buildId: build.id,
    status: "no-artifact",
    attempts: [],
  });
});

describe("Console CRP timings API", () => {
  it.each([
    null,
    [],
    { ...body, repo: "openshift/console-operator" },
    { ...body, repo: "constructor" },
    { ...body, repo: "__proto__" },
    { ...body, builds: Array.from({ length: 9 }, () => build) },
    { ...body, builds: [{ ...build, id: Number(build.id) }] },
    {
      ...body,
      builds: [{ ...build, objectPrefix: `${build.objectPrefix}../` }],
    },
    { ...body, job: "https://example.com" },
  ])("rejects invalid requests before any upstream fetch: %j", async (data) => {
    const rejected = await POST(request(data));
    expect(rejected.status).toBe(400);
    expect(cache.getOrLoad).not.toHaveBeenCalled();
    expect(fetchCrpTimings).not.toHaveBeenCalled();
  });

  it("requires the job to exist in the Console catalog", async () => {
    cache.getOrLoad.mockResolvedValue([]);
    const unknownJob = await POST(request(body));
    expect(unknownJob.status).toBe(400);
    expect(fetchCrpTimings).not.toHaveBeenCalled();
  });

  it("returns exact string build IDs and caches completed results", async () => {
    const response = await POST(request(body));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toStrictEqual({
      results: [{ buildId: build.id, status: "no-artifact", attempts: [] }],
    });
    expect(cache.set).toHaveBeenCalledWith(
      keys.crpTimings(build.id),
      expect.objectContaining({ buildId: build.id }),
      TTL.IMMUTABLE,
    );
  });

  it("uses the timing cache unless force is requested", async () => {
    const cached = { buildId: build.id, status: "analyzed", attempts: [] };
    cache.get.mockResolvedValue(cached);
    const cachedResponse = await POST(request(body));
    await expect(cachedResponse.json()).resolves.toStrictEqual({
      results: [cached],
    });
    expect(fetchCrpTimings).not.toHaveBeenCalled();
    await POST(request({ ...body, force: true }));
    expect(fetchCrpTimings).toHaveBeenCalledTimes(1);
  });

  it.each(["error", "analyzed"] as const)(
    "does not cache %s results with upstream errors",
    async (status) => {
      vi.mocked(fetchCrpTimings).mockResolvedValue({
        buildId: build.id,
        status,
        attempts: [],
        error: "HTTP 403",
      });
      const errored = await POST(request(body));
      expect(errored.status).toBe(200);
      expect(cache.set).not.toHaveBeenCalled();
    },
  );

  it("does not read or write immutable timing caches for pending builds", async () => {
    vi.mocked(fetchCrpTimings).mockResolvedValue({
      buildId: build.id,
      status: "excluded",
      attempts: [],
    });
    await POST(request({ ...body, builds: [{ ...build, result: "PENDING" }] }));
    expect(cache.get).not.toHaveBeenCalled();
    expect(cache.set).not.toHaveBeenCalled();
  });

  it("returns upstream catalog failures as 502 responses", async () => {
    cache.getOrLoad.mockRejectedValue(new Error("GCS unavailable"));
    const response = await POST(request(body));
    expect(response.status).toBe(502);
    await expect(response.json()).resolves.toStrictEqual({
      error: "GCS unavailable",
    });
  });

  it("returns a non-Error upstream failure as a 502 response", async () => {
    cache.getOrLoad.mockRejectedValue("GCS exploded");
    const response = await POST(request(body));
    expect(response.status).toBe(502);
    await expect(response.json()).resolves.toStrictEqual({
      error: "GCS exploded",
    });
  });

  it("loads the Console catalog on a cache miss", async () => {
    cache.getOrLoad.mockImplementation(
      (_key: unknown, _ttl: unknown, load: () => unknown) =>
        Promise.resolve(load()),
    );
    vi.mocked(fetchCatalog).mockResolvedValue([
      {
        id: "main",
        jobs: [
          {
            name: job,
            branch: "main",
            suffix: "e2e-gcp-console",
            lastRunIso: null,
          },
        ],
      },
    ]);
    const response = await POST(request(body));
    expect(response.status).toBe(200);
    expect(fetchCatalog).toHaveBeenCalledWith(
      expect.objectContaining({ repo: "openshift/console" }),
    );
  });
});

describe("Console CRP timings request body shapes", () => {
  it.each(["not json at all", "", '"openshift/console"', "42", "true"])(
    "rejects the unparseable or non-object payload %j",
    async (payload) => {
      const response = await POST(
        new Request("http://localhost/api/crp-timings", {
          method: "POST",
          body: payload,
        }),
      );
      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toStrictEqual({
        error: "Invalid JSON body",
      });
      expect(cache.getOrLoad).not.toHaveBeenCalled();
    },
  );

  it.each([
    { ...body, job: 42 },
    { ...body, job: null },
    { ...body, builds: "every build" },
    { ...body, builds: null },
    { repo: "openshift/console", job },
  ])("rejects the malformed field set %j", async (data) => {
    const response = await POST(request(data));
    expect(response.status).toBe(400);
    expect(cache.getOrLoad).not.toHaveBeenCalled();
  });

  it("rejects a request with no repo at all", async () => {
    const response = await POST(request({ job, builds: [build] }));
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toStrictEqual({
      error: "CRP timings are only available for openshift/console",
    });
  });
});
