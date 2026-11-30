import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Cache } from "@/lib/cache";
import { keys, TTL } from "@/lib/cache/keys";
import { fetchCatalog, fetchJobLastRun } from "@/lib/ci/catalog";
import type { BranchEntry, JobRef } from "@/lib/ci/types";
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
vi.mock(import("@/lib/ci/catalog"), () => ({
  fetchCatalog: vi.fn<typeof fetchCatalog>(),
  fetchJobLastRun: vi.fn<typeof fetchJobLastRun>(),
}));

const playwright = "pull-ci-openshift-console-main-e2e-playwright";
const gcpConsole = "pull-ci-openshift-console-main-e2e-gcp-console";
const catalog: BranchEntry[] = [
  {
    id: "main",
    jobs: [
      {
        name: gcpConsole,
        branch: "main",
        suffix: "e2e-gcp-console",
        lastRunIso: null,
      },
      {
        name: playwright,
        branch: "main",
        suffix: "e2e-playwright",
        lastRunIso: null,
      },
    ],
  },
];

const lastRuns: Record<string, string | null> = {
  [gcpConsole]: "2026-11-24T10:00:00.000Z",
  [playwright]: null,
};

function request(query: string): Request {
  return new Request(`http://localhost/api/jobs?${query}`);
}

async function errorOf(res: Response): Promise<string> {
  const parsed = (await res.json()) as { error: string };
  return parsed.error;
}

beforeEach(() => {
  vi.resetAllMocks();
  cache.getOrLoad.mockImplementation(
    (_key: unknown, _ttl: unknown, load: () => unknown) =>
      Promise.resolve(load()),
  );
  vi.mocked(fetchCatalog).mockResolvedValue(catalog);
  vi.mocked(fetchJobLastRun).mockImplementation((name) =>
    Promise.resolve(lastRuns[name] ?? null),
  );
});

describe("jobs API parameter validation", () => {
  it.each(["", "repo=openshift%2Fconsole", "branch=&repo=openshift%2Fconsole"])(
    "requires a branch param: %j",
    async (query) => {
      const res = await GET(request(query));

      expect(res.status).toBe(400);
      await expect(errorOf(res)).resolves.toBe("branch param required");
      expect(fetchCatalog).not.toHaveBeenCalled();
    },
  );

  it.each(["constructor", "__proto__", "toString", "openshift/missing"])(
    "rejects the unknown repo %j with 400",
    async (repo) => {
      const res = await GET(
        request(`branch=main&repo=${encodeURIComponent(repo)}`),
      );

      expect(res.status).toBe(400);
      await expect(errorOf(res)).resolves.toBe(`Unknown repo "${repo}"`);
      expect(fetchCatalog).not.toHaveBeenCalled();
    },
  );

  it("rejects a request with no repo param", async () => {
    const res = await GET(request("branch=main"));

    expect(res.status).toBe(400);
    await expect(errorOf(res)).resolves.toBe('Unknown repo ""');
  });

  it("rejects a branch that is absent from the catalog", async () => {
    const res = await GET(
      request("branch=release-9.9&repo=openshift%2Fconsole"),
    );

    expect(res.status).toBe(400);
    await expect(errorOf(res)).resolves.toBe("Unknown branch: release-9.9");
    expect(fetchJobLastRun).not.toHaveBeenCalled();
  });
});

describe("jobs API listing", () => {
  it("enriches every job in the branch with its last-run date", async () => {
    const res = await GET(request("branch=main&repo=openshift%2Fconsole"));

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toStrictEqual({
      jobs: [
        { ...catalog[0].jobs[0], lastRunIso: lastRuns[gcpConsole] },
        { ...catalog[0].jobs[1], lastRunIso: null },
      ] satisfies JobRef[],
    });
    expect(cache.getOrLoad).toHaveBeenCalledWith(
      keys.jobLastRun(gcpConsole),
      TTL.JOB_LAST_RUN,
      expect.any(Function),
    );
  });

  it("returns an empty job list for a branch with no jobs", async () => {
    vi.mocked(fetchCatalog).mockResolvedValue([{ id: "main", jobs: [] }]);

    const res = await GET(request("branch=main&repo=openshift%2Fconsole"));

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toStrictEqual({ jobs: [] });
  });

  it("answers 502 JSON when the catalog fetch rejects", async () => {
    vi.mocked(fetchCatalog).mockRejectedValue(new Error("GCS unavailable"));

    const res = await GET(request("branch=main&repo=openshift%2Fconsole"));

    expect(res.status).toBe(502);
    await expect(res.json()).resolves.toStrictEqual({
      error: "GCS unavailable",
    });
  });

  it("answers 502 JSON when the last-run fan-out rejects", async () => {
    vi.mocked(fetchJobLastRun).mockRejectedValue(new Error("prow 403"));

    const res = await GET(request("branch=main&repo=openshift%2Fconsole"));

    expect(res.status).toBe(502);
    await expect(res.json()).resolves.toStrictEqual({ error: "prow 403" });
  });
});
