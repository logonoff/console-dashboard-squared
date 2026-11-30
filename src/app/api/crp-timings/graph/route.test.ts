import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Cache } from "@/lib/cache";
import { fetchCatalog } from "@/lib/ci/catalog";
import { fetchCrpTimings } from "@/lib/ci/crp";
import {
  crpChartRows,
  crpLoadOption,
  crpTrendOption,
  crpTrendRows,
} from "@/lib/ci/crpCharts";
import { parseCrpTimings } from "@/lib/ci/crpTimings";
import { gcsGetText } from "@/lib/ci/gcs";
import { fetchBuildsInWindow } from "@/lib/ci/prow";
import type { Build, CrpTimingResult } from "@/lib/ci/types";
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
}));
vi.mock(import("@/lib/ci/prow"), () => ({
  fetchBuildsInWindow: vi.fn<typeof fetchBuildsInWindow>(),
}));
vi.mock(import("@/lib/ci/gcs"), () => ({
  gcsGetText: vi.fn<typeof gcsGetText>(),
}));
vi.mock(import("@/lib/ci/crp"), async (original) => ({
  ...(await original()),
  fetchCrpTimings: vi.fn<typeof fetchCrpTimings>(),
}));

const job = "pull-ci-openshift-console-main-e2e-gcp-console";
const build: Build = {
  id: "2110003893407584256",
  result: "FAILURE",
  jobName: job,
  startedIso: "2026-10-13T13:45:40.000Z",
  startedMs: 1_791_899_140_000,
  durationMs: 1,
  objectPrefix: `pr-logs/pull/openshift_console/17379/${job}/2110003893407584256/`,
  prNumber: 17_379,
  prTitle: null,
  prAuthor: null,
  baseRef: "main",
  spyglassUrl: "",
};
const loads = parseCrpTimings(
  readFileSync(
    path.join(
      import.meta.dirname,
      "../../../../lib/ci/__fixtures__/crp-blame-timings.json",
    ),
    "utf8",
  ),
);
const result: CrpTimingResult = {
  buildId: build.id,
  status: "analyzed",
  attempts: [
    { retry: 0, sourcePath: "original", loads: loads.slice(0, 1) },
    { retry: 1, sourcePath: "retry", loads },
  ],
};
function request(params: Record<string, string | undefined> = {}) {
  const query = new URLSearchParams({ job });
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined) {
      query.set(name, value);
    }
  }
  return new Request(`http://localhost/api/crp-timings/graph?${query}`);
}

beforeEach(() => {
  vi.resetAllMocks();
  cache.getOrLoad.mockImplementation((_key, _ttl, load) =>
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
  vi.mocked(fetchBuildsInWindow).mockResolvedValue({
    builds: [build],
    pagesFetched: 1,
    truncated: false,
  });
  vi.mocked(fetchCrpTimings).mockResolvedValue(result);
  vi.mocked(gcsGetText).mockImplementation((name) =>
    Promise.resolve(
      name.endsWith("started.json")
        ? '{"timestamp":1791899140}'
        : '{"result":"FAILURE"}',
    ),
  );
});

describe("CRP graph PNG API", () => {
  it("renders a real SVG with the requested dimensions and chart content", async () => {
    const response = await GET(
      request({ width: "800", height: "400", hideWithoutTimings: "1" }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe(
      "image/svg+xml; charset=utf-8",
    );
    expect(response.headers.get("X-CI-History-Truncated")).toBe("false");
    expect(response.headers.get("Content-Disposition")).toContain(
      "crp-timings-trend.svg",
    );
    const svg = await response.text();
    expect(svg.startsWith("<svg")).toBe(true);
    expect(svg).toContain('width="800"');
    expect(svg).toContain('height="400"');
    expect(svg).toContain("<path");
    expect(svg).toContain("CRP-blame");
  });

  it("renders a specific build and retry from GCS without requiring Prow history", async () => {
    const response = await GET(
      request({ view: "loads", pr: "17379", buildId: build.id, retry: "0" }),
    );
    expect(response.status).toBe(200);
    expect(fetchBuildsInWindow).not.toHaveBeenCalled();
    expect(gcsGetText).toHaveBeenCalledWith(
      `${build.objectPrefix}finished.json`,
    );
    expect(fetchCrpTimings).toHaveBeenCalledWith(
      expect.objectContaining({
        id: build.id,
        result: "FAILURE",
        objectPrefix: build.objectPrefix,
      }),
    );
    expect(response.headers.get("Content-Disposition")).toContain(
      "crp-timings-loads.svg",
    );
  });

  it.each([
    { job: "https://example.com" },
    { repo: "openshift/console-operator" },
    { repo: "constructor" },
    { repo: "__proto__" },
    { view: "invalid" },
    { metric: "" },
    { width: "30000" },
    { height: "NaN" },
    { days: "Infinity" },
    { days: "0" },
    { width: "800.5" },
    { hideWithoutTimings: "yes" },
    { force: "invalid" },
    { retry: "-1", view: "loads" },
    { view: "loads", buildId: build.id },
    { view: "loads", pr: "17379" },
    { view: "loads", pr: "../17379", buildId: build.id },
    { view: "loads", pr: "17379", buildId: "2110003893407584256/../" },
    { buildId: build.id, pr: "17379" },
    { retry: "0" },
  ])("rejects invalid inputs before upstream fetching: %j", async (params) => {
    const response = await GET(request(params));
    expect(response.status).toBe(400);
    expect(fetchCatalog).not.toHaveBeenCalled();
    expect(response.headers.get("Content-Type")).toContain("application/json");
  });

  it("validates the Console job against the catalog", async () => {
    vi.mocked(fetchCatalog).mockResolvedValue([]);
    const noCatalog = await GET(request());
    expect(noCatalog.status).toBe(400);
    expect(fetchCrpTimings).not.toHaveBeenCalled();
  });

  it("combines repeated job parameters for all-branch share URLs", async () => {
    const releaseJob = job.replace("-main-", "-release-5.1-");
    const releaseBuild = {
      ...build,
      id: "2110003893407584257",
      jobName: releaseJob,
      objectPrefix: `pr-logs/pull/openshift_console/17379/${releaseJob}/2110003893407584257/`,
    };
    vi.mocked(fetchCatalog).mockResolvedValue([
      {
        id: "main",
        jobs: [job, releaseJob].map((name) => ({
          name,
          branch: "main",
          suffix: "e2e-gcp-console",
          lastRunIso: null,
        })),
      },
    ]);
    vi.mocked(fetchBuildsInWindow).mockImplementation(({ jobName }) =>
      Promise.resolve({
        builds: [jobName === job ? build : releaseBuild],
        pagesFetched: 1,
        truncated: false,
      }),
    );
    vi.mocked(fetchCrpTimings).mockImplementation((requested) =>
      Promise.resolve({
        ...result,
        buildId: requested.id,
      }),
    );
    const url = new URL(request().url);
    url.searchParams.append("job", releaseJob);
    const response = await GET(new Request(url));
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe(
      "image/svg+xml; charset=utf-8",
    );
    expect(response.headers.get("X-CI-Runs-Analyzed")).toBe("2");
    expect(fetchBuildsInWindow).toHaveBeenCalledTimes(2);
    expect(fetchCrpTimings).toHaveBeenCalledWith(
      expect.objectContaining({ id: releaseBuild.id }),
    );
  });

  it("deduplicates repeated jobs and validates every shared job", async () => {
    const url = new URL(request().url);
    url.searchParams.append("job", job);
    const deduped = await GET(new Request(url));
    expect(deduped.status).toBe(200);
    expect(fetchBuildsInWindow).toHaveBeenCalledTimes(1);
    url.searchParams.append("job", job.replace("-main-", "-release-5.1-"));
    const invalid = await GET(new Request(url));
    expect(invalid.status).toBe(400);
    expect(fetchBuildsInWindow).toHaveBeenCalledTimes(1);
  });

  it("requires a single job for a repeated-load graph", async () => {
    const url = new URL(request({ view: "loads" }).url);
    url.searchParams.append("job", job.replace("-main-", "-release-5.1-"));
    const rejected = await GET(new Request(url));
    expect(rejected.status).toBe(400);
    expect(fetchCatalog).not.toHaveBeenCalled();
  });

  it("renders an SVG and labels truncation when the larger page cap is reached", async () => {
    vi.mocked(fetchBuildsInWindow).mockResolvedValue({
      builds: [build],
      pagesFetched: 8,
      truncated: true,
    });
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe(
      "image/svg+xml; charset=utf-8",
    );
    expect(response.headers.get("X-CI-History-Truncated")).toBe("true");
    expect(fetchBuildsInWindow).toHaveBeenCalledWith(
      expect.objectContaining({ maxPages: 32 }),
    );
    expect(fetchCrpTimings).toHaveBeenCalledTimes(1);
  });

  it("does not reuse the dashboard's truncated eight-page history cache", async () => {
    cache.get.mockImplementation((key: string) =>
      Promise.resolve(
        key.startsWith("runs:")
          ? { builds: [], pagesFetched: 8, truncated: true }
          : undefined,
      ),
    );
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect(response.headers.get("X-CI-History-Truncated")).toBe("false");
    expect(fetchBuildsInWindow).toHaveBeenCalledWith(
      expect.objectContaining({ maxPages: 32 }),
    );
  });

  it("reuses complete dashboard history without refetching it", async () => {
    cache.get.mockImplementation((key: string) =>
      Promise.resolve(
        key.startsWith("runs:")
          ? { builds: [build], pagesFetched: 1, truncated: false }
          : undefined,
      ),
    );
    const cached = await GET(request());
    expect(cached.status).toBe(200);
    expect(fetchBuildsInWindow).not.toHaveBeenCalled();
  });

  it("returns 404 when timing data is absent", async () => {
    vi.mocked(fetchCrpTimings).mockResolvedValue({
      ...result,
      status: "no-artifact",
      attempts: [],
    });
    const noData = await GET(request());
    expect(noData.status).toBe(404);
  });

  it.each([{ metric: "missing" }, { view: "loads", retry: "2" }])(
    "returns 404 when the metric or the retry is absent: %j",
    async (params) => {
      const missing = await GET(request(params));
      expect(missing.status).toBe(404);
    },
  );

  it("reports partial upstream failures instead of silently exporting an incomplete graph", async () => {
    vi.mocked(fetchCrpTimings).mockResolvedValue({
      ...result,
      error: "HTTP 403",
    });
    const response = await GET(request());
    expect(response.status).toBe(502);
    const body = (await response.json()) as { error: string };
    expect(body.error).toContain("HTTP 403");
  });

  it.each(['"nope"', "1e999", "-1", "8640000000001", "null"])(
    "rejects the unusable build start timestamp %s with 502",
    async (timestamp) => {
      vi.mocked(gcsGetText).mockImplementation((name) =>
        Promise.resolve(
          name.endsWith("started.json")
            ? `{"timestamp":${timestamp}}`
            : '{"result":"FAILURE"}',
        ),
      );
      const response = await GET(
        request({ view: "loads", pr: "17379", buildId: build.id }),
      );
      expect(response.status).toBe(502);
      await expect(response.json()).resolves.toStrictEqual({
        error: "Invalid build start timestamp",
      });
      expect(fetchCrpTimings).not.toHaveBeenCalled();
    },
  );

  it("leaves the base ref empty for a job name without a branch segment", async () => {
    const branchless = "pull-ci-openshift-console-nobranch-e2e";
    vi.mocked(fetchCatalog).mockResolvedValue([
      {
        id: "main",
        jobs: [
          {
            name: branchless,
            branch: "main",
            suffix: "e2e",
            lastRunIso: null,
          },
        ],
      },
    ]);
    const response = await GET(
      request({
        job: branchless,
        view: "loads",
        pr: "17379",
        buildId: build.id,
      }),
    );
    expect(response.status).toBe(200);
    expect(fetchCrpTimings).toHaveBeenCalledWith(
      expect.objectContaining({
        baseRef: "",
        objectPrefix: `pr-logs/pull/openshift_console/17379/${branchless}/${build.id}/`,
      }),
    );
  });

  it("returns 404 for a missing build and 409 for an unfinished build", async () => {
    vi.mocked(gcsGetText).mockResolvedValue(null);
    const missing = await GET(
      request({ view: "loads", pr: "17379", buildId: build.id }),
    );
    expect(missing.status).toBe(404);
    vi.mocked(gcsGetText).mockImplementation((name) =>
      Promise.resolve(
        name.endsWith("started.json") ? '{"timestamp":1791899140}' : null,
      ),
    );
    const unfinished = await GET(
      request({ view: "loads", pr: "17379", buildId: build.id }),
    );
    expect(unfinished.status).toBe(409);
  });

  it("shares timing caches and force refresh with the JSON endpoint", async () => {
    cache.get.mockImplementation((key: string) =>
      Promise.resolve(key.startsWith("crptimings:") ? result : undefined),
    );
    const shared = await GET(request());
    expect(shared.status).toBe(200);
    expect(fetchCrpTimings).not.toHaveBeenCalled();
    const forced = await GET(request({ force: "1" }));
    expect(forced.status).toBe(200);
    expect(fetchCrpTimings).toHaveBeenCalledTimes(1);
  });
});

describe("shared dashboard and PNG chart definitions", () => {
  it("retains zero measurements, filters only absent metrics, and keeps matching labels and points", () => {
    const other = {
      ...build,
      id: "2110003893407584257",
      startedMs: build.startedMs + 1,
    };
    const zero = {
      ...result,
      attempts: [
        {
          retry: 0,
          sourcePath: "zero",
          loads: [[{ name: "sum", duration: 0 }]],
        },
      ],
    };
    const rows = crpChartRows({ builds: [other, build], results: [zero] });
    const filtered = crpTrendRows(rows, "sum", true);
    expect(filtered).toHaveLength(1);
    expect(filtered[0].stats?.mean).toBe(0);
    const option = crpTrendOption(filtered, "sum", {
      textColor: "#151515",
      timeZone: "UTC",
      interactive: false,
    });
    expect(option.dataZoom).toBeUndefined();
    expect(option.xAxis).toMatchObject({ data: ["Oct 13, 01:45 PM"] });
    expect(option.yAxis).toMatchObject({
      name: "Duration (ms)",
      axisLine: { show: true },
    });
    expect(option.series).toMatchObject([{ data: [{ value: 0 }] }]);
  });

  it("uses the selected retry's page loads and sums repeated component occurrences", () => {
    const option = crpLoadOption(
      result.attempts[1],
      "LoadingBox:DashboardsPage",
    );
    expect(option.xAxis).toMatchObject({
      data: ["Load 1", "Load 2", "Load 3"],
    });
    expect(option.series).toMatchObject([
      {
        data: [
          { value: expect.closeTo(339.4) as number },
          { value: expect.closeTo(320.5) as number },
          { value: expect.closeTo(314.1) as number },
        ],
      },
    ]);
  });
});
