import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Cache } from "@/lib/cache";
import { fetchCatalog } from "@/lib/ci/catalog";
import { fetchBuildsInWindow } from "@/lib/ci/prow";
import type { BranchEntry, Build } from "@/lib/ci/types";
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
vi.mock(import("@/lib/ci/prow"), () => ({
  fetchBuildsInWindow: vi.fn<typeof fetchBuildsInWindow>(),
}));

const job = "pull-ci-openshift-console-main-e2e-gcp-console";
const buildId = "2110003893407584256";
const build: Build = {
  id: buildId,
  jobName: job,
  result: "FAILURE",
  startedIso: "2026-11-20T10:00:00.000Z",
  startedMs: Date.parse("2026-11-20T10:00:00.000Z"),
  durationMs: 1000,
  prNumber: 17_379,
  prTitle: null,
  prAuthor: null,
  baseRef: "main",
  objectPrefix: `pr-logs/pull/openshift_console/17379/${job}/${buildId}/`,
  spyglassUrl: "",
};
const catalog: BranchEntry[] = [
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
];

const NOW_ISO = "2026-11-24T12:00:00.000Z";
const BASE_QUERY = `repo=openshift%2Fconsole&job=${job}`;

function request(query: string): Request {
  return new Request(`http://localhost/api/runs?${query}`);
}

async function errorOf(res: Response): Promise<string> {
  const parsed = (await res.json()) as { error: string };
  return parsed.error;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOW_ISO));
  vi.resetAllMocks();
  cache.getOrLoad.mockImplementation(
    (_key: unknown, _ttl: unknown, load: () => unknown) =>
      Promise.resolve(load()),
  );
  vi.mocked(fetchCatalog).mockResolvedValue(catalog);
  vi.mocked(fetchBuildsInWindow).mockResolvedValue({
    builds: [build],
    pagesFetched: 1,
    truncated: false,
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("runs API window validation", () => {
  it.each(["abc", "", "0", "91", "-1", "1.5", "Infinity", "NaN", " 7"])(
    "rejects days=%j with 400 before any upstream fetch",
    async (days) => {
      const res = await GET(
        request(`${BASE_QUERY}&days=${encodeURIComponent(days)}`),
      );

      expect(res.status).toBe(400);
      await expect(errorOf(res)).resolves.toBe(
        "days must be an integer between 1 and 90",
      );
      expect(fetchBuildsInWindow).not.toHaveBeenCalled();
      expect(fetchCatalog).not.toHaveBeenCalled();
    },
  );

  it.each(["1", "14", "90"])("accepts days=%s", async (days) => {
    const res = await GET(request(`${BASE_QUERY}&days=${days}`));

    expect(res.status).toBe(200);
    const payload = (await res.json()) as { windowDays: number };
    expect(payload.windowDays).toBe(Number(days));
  });

  it("rejects a force value that is neither a boolean literal nor absent", async () => {
    const res = await GET(request(`${BASE_QUERY}&force=yes`));

    expect(res.status).toBe(400);
    await expect(errorOf(res)).resolves.toBe(
      "force must be 0, 1, false, or true",
    );
    expect(fetchBuildsInWindow).not.toHaveBeenCalled();
  });
});

describe("runs API job validation", () => {
  it.each(["constructor", "__proto__", "toString", "openshift/missing"])(
    "rejects the unknown repo %j with 400",
    async (repo) => {
      const res = await GET(
        request(`repo=${encodeURIComponent(repo)}&job=${job}`),
      );

      expect(res.status).toBe(400);
      await expect(errorOf(res)).resolves.toBe(`Unknown repo "${repo}"`);
      expect(fetchCatalog).not.toHaveBeenCalled();
    },
  );

  it("rejects a request with no repo param", async () => {
    const res = await GET(request(`job=${job}`));

    expect(res.status).toBe(400);
    await expect(errorOf(res)).resolves.toBe('Unknown repo ""');
  });

  it.each([
    "repo=openshift%2Fconsole&job=https%3A%2F%2Fexample.com",
    "repo=openshift%2Fconsole&job=pull-ci-openshift-console-main",
    "repo=openshift%2Fconsole&job=",
    "repo=openshift%2Fconsole",
  ])("rejects the malformed or absent job name in %j", async (query) => {
    const res = await GET(request(query));

    expect(res.status).toBe(400);
    await expect(errorOf(res)).resolves.toBe("Invalid job name");
    expect(fetchCatalog).not.toHaveBeenCalled();
  });

  it("rejects a job that is absent from the catalog", async () => {
    vi.mocked(fetchCatalog).mockResolvedValue([{ id: "main", jobs: [] }]);

    const res = await GET(request(BASE_QUERY));

    expect(res.status).toBe(400);
    await expect(errorOf(res)).resolves.toBe(`Unknown job: ${job}`);
    expect(fetchBuildsInWindow).not.toHaveBeenCalled();
  });
});

describe("runs API build listing", () => {
  it("returns the builds with the resolved window metadata", async () => {
    const res = await GET(request(`${BASE_QUERY}&days=7`));

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toStrictEqual({
      builds: [build],
      pagesFetched: 1,
      truncated: false,
      windowDays: 7,
      windowStartIso: "2026-11-17T12:00:00.000Z",
      windowEndIso: NOW_ISO,
      job,
    });
    expect(fetchBuildsInWindow).toHaveBeenCalledWith({
      jobName: job,
      cutoffMs: Date.parse("2026-11-17T12:00:00.000Z"),
    });
  });

  it("defaults the window to 14 days", async () => {
    const res = await GET(request(BASE_QUERY));

    const payload = (await res.json()) as {
      windowDays: number;
      windowStartIso: string;
    };
    expect(payload.windowDays).toBe(14);
    expect(payload.windowStartIso).toBe("2026-11-10T12:00:00.000Z");
  });

  it.each([
    ["1", true],
    ["true", true],
    ["0", false],
    ["false", false],
  ])("passes force=%s to the runs cache as %s", async (value, expected) => {
    await GET(request(`${BASE_QUERY}&force=${value}`));

    expect(cache.getOrLoad).toHaveBeenLastCalledWith(
      expect.stringContaining(`runs:v1:${job}:14:`),
      expect.anything(),
      expect.any(Function),
      { force: expected },
    );
  });

  it("answers 502 when the prow scrape fails", async () => {
    vi.mocked(fetchBuildsInWindow).mockRejectedValue(new Error("prow 403"));

    const res = await GET(request(BASE_QUERY));

    expect(res.status).toBe(502);
    await expect(res.json()).resolves.toStrictEqual({ error: "prow 403" });
  });

  it("answers 502 when the catalog lookup fails", async () => {
    vi.mocked(fetchCatalog).mockRejectedValue("catalog exploded");

    const res = await GET(request(BASE_QUERY));

    expect(res.status).toBe(502);
    await expect(errorOf(res)).resolves.toBe("catalog exploded");
  });
});
