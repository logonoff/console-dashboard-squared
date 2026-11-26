import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Cache } from "@/lib/cache";
import { aggregate } from "@/lib/ci/aggregate";
import { analyzeBuild } from "@/lib/ci/analyze";
import { fetchCatalog } from "@/lib/ci/catalog";
import { resolveDevVersion } from "@/lib/ci/devVersion";
import { fetchBuildsInWindow } from "@/lib/ci/prow";
import type {
  Analysis,
  Build,
  BuildId,
  DevVersionResult,
  RunResult,
} from "@/lib/ci/types";
import { generateBulkTriagePrompt } from "@/lib/jira/bulkPrompt";
import { GET } from "./route";

const cache = vi.hoisted(() => ({
  get: vi.fn<() => Promise<undefined>>(),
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
vi.mock(import("@/lib/ci/analyze"), () => ({
  analyzeBuild: vi.fn<typeof analyzeBuild>(),
}));
vi.mock(import("@/lib/ci/aggregate"), () => ({
  aggregate: vi.fn<typeof aggregate>(),
}));
vi.mock(import("@/lib/ci/devVersion"), () => ({
  resolveDevVersion: vi.fn<typeof resolveDevVersion>(),
}));
vi.mock(import("@/lib/jira/bulkPrompt"), () => ({
  generateBulkTriagePrompt: vi.fn<typeof generateBulkTriagePrompt>(),
}));

const job = "pull-ci-openshift-console-main-e2e-gcp-console";
const buildId = "2110003893407584256" as BuildId;
const build: Build = {
  id: buildId,
  jobName: job,
  result: "FAILURE",
  startedIso: "2026-10-13T13:45:40.000Z",
  startedMs: 1_791_899_140_000,
  durationMs: 1,
  objectPrefix: `pr-logs/pull/openshift_console/17379/${job}/${buildId}/`,
  prNumber: 17_379,
  prTitle: null,
  prAuthor: null,
  baseRef: "main",
  spyglassUrl: "",
};
const run: RunResult = {
  buildId,
  startedIso: build.startedIso,
  prowResult: "FAILURE",
  status: "analyzed",
  sourcePaths: ["junit-playwright.xml"],
  suites: [],
};
const analysis: Analysis = {
  job: {
    branch: "main",
    suffix: "e2e-gcp-console",
    name: job,
    lastRunIso: null,
  },
  windowDays: 7,
  windowStartIso: "2026-10-12T00:00:00.000Z",
  windowEndIso: "2026-10-19T00:00:00.000Z",
  builds: [build],
  runs: [run],
  suites: [],
  counts: { total: 1, analyzed: 1, noArtifact: 0, excluded: 0, errored: 0 },
  generatedAtIso: "2026-10-19T00:00:00.000Z",
};
const devVersion: DevVersionResult = {
  version: "5.1",
  jiraVersion: "5.1.0",
  sourceBranch: "release-5.1",
  resolvedVia: "sha",
};

function request(query: string): Request {
  return new Request(`http://localhost:3000/api/bulk-prompt?${query}`);
}

const BASE_QUERY = `repo=openshift%2Fconsole&job=${job}&days=7`;

beforeEach(() => {
  vi.resetAllMocks();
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
  vi.mocked(fetchBuildsInWindow).mockResolvedValue({
    builds: [build],
    pagesFetched: 1,
    truncated: false,
  });
  vi.mocked(analyzeBuild).mockResolvedValue(run);
  vi.mocked(aggregate).mockReturnValue(analysis);
  vi.mocked(resolveDevVersion).mockResolvedValue(devVersion);
  vi.mocked(generateBulkTriagePrompt).mockReturnValue("# triage prompt");
});

describe("bulk-prompt API filter params", () => {
  it("defaults to the dashboard switch defaults (low-sample and ci-steps hidden)", async () => {
    const res = await GET(request(BASE_QUERY));

    expect(res.status).toBe(200);
    expect(generateBulkTriagePrompt).toHaveBeenCalledWith(
      analysis,
      devVersion,
      expect.objectContaining({ repo: "openshift/console" }),
      { showLowSample: false, showCiSteps: false, qeFixesOnly: false },
    );
  });

  it("passes the filter switches through as prompt options", async () => {
    await GET(
      request(`${BASE_QUERY}&showLowSample=1&showCiSteps=1&qeFixesOnly=1`),
    );

    expect(generateBulkTriagePrompt).toHaveBeenCalledWith(
      analysis,
      devVersion,
      expect.objectContaining({ repo: "openshift/console" }),
      { showLowSample: true, showCiSteps: true, qeFixesOnly: true },
    );
  });

  it("returns the generated prompt as markdown with a matching filename", async () => {
    const res = await GET(request(BASE_QUERY));

    await expect(res.text()).resolves.toBe("# triage prompt");
    expect(res.headers.get("Content-Type")).toBe(
      "text/markdown; charset=utf-8",
    );
    expect(res.headers.get("Content-Disposition")).toContain(
      "bulk-triage-e2e-gcp-console-7d.md",
    );
  });
});
