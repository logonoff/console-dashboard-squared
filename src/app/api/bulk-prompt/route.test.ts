import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Cache } from "@/lib/cache";
import { aggregate } from "@/lib/ci/aggregate";
import { analyzeBuild } from "@/lib/ci/analyze";
import { fetchCatalog } from "@/lib/ci/catalog";
import { AGGREGATE_BRANCH } from "@/lib/ci/constants";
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

async function errorOf(res: Response): Promise<string> {
  const parsed = (await res.json()) as { error: string };
  return parsed.error;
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

  it.each([
    ["showLowSample", "1", true],
    ["showLowSample", "true", true],
    ["showLowSample", "0", false],
    ["showLowSample", "false", false],
    ["showCiSteps", "1", true],
    ["showCiSteps", "true", true],
    ["showCiSteps", "0", false],
    ["showCiSteps", "false", false],
    ["qeFixesOnly", "1", true],
    ["qeFixesOnly", "true", true],
    ["qeFixesOnly", "0", false],
    ["qeFixesOnly", "false", false],
  ])("reads %s=%s as %s", async (name, value, expected) => {
    const res = await GET(request(`${BASE_QUERY}&${name}=${value}`));

    expect(res.status).toBe(200);
    expect(generateBulkTriagePrompt).toHaveBeenCalledWith(
      analysis,
      devVersion,
      expect.anything(),
      expect.objectContaining({ [name]: expected }),
    );
  });

  it.each(["showLowSample", "showCiSteps", "qeFixesOnly"])(
    "rejects a non-boolean %s with 400",
    async (name) => {
      const res = await GET(request(`${BASE_QUERY}&${name}=yes`));

      expect(res.status).toBe(400);
      await expect(errorOf(res)).resolves.toBe(
        `${name} must be 0, 1, false, or true`,
      );
      expect(fetchBuildsInWindow).not.toHaveBeenCalled();
    },
  );
});

describe("bulk-prompt API window validation", () => {
  it.each(["abc", "", "0", "91", "-1", "1.5", "Infinity"])(
    "rejects days=%j with 400 before any upstream fetch",
    async (days) => {
      const res = await GET(
        request(
          `repo=openshift%2Fconsole&job=${job}&days=${encodeURIComponent(days)}`,
        ),
      );

      expect(res.status).toBe(400);
      await expect(errorOf(res)).resolves.toBe(
        "days must be an integer between 1 and 90",
      );
      expect(fetchBuildsInWindow).not.toHaveBeenCalled();
      expect(fetchCatalog).not.toHaveBeenCalled();
    },
  );

  it("rejects a non-boolean force value", async () => {
    const res = await GET(request(`${BASE_QUERY}&force=yes`));

    expect(res.status).toBe(400);
    await expect(errorOf(res)).resolves.toBe(
      "force must be 0, 1, false, or true",
    );
  });

  it("bypasses the run cache when force=1", async () => {
    const res = await GET(request(`${BASE_QUERY}&force=1`));

    expect(res.status).toBe(200);
    expect(analyzeBuild).toHaveBeenCalledWith(build);
  });
});

describe("bulk-prompt API job selection", () => {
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

  it("requires either a job or a suffix", async () => {
    const res = await GET(request("repo=openshift%2Fconsole"));

    expect(res.status).toBe(400);
    await expect(errorOf(res)).resolves.toBe(
      "Provide either ?job=<full-job-name> or ?suffix=<job-suffix>",
    );
    expect(fetchCatalog).not.toHaveBeenCalled();
  });

  it("rejects supplying both a job and a suffix", async () => {
    const res = await GET(
      request(`repo=openshift%2Fconsole&job=${job}&suffix=e2e-gcp-console`),
    );

    expect(res.status).toBe(400);
    await expect(errorOf(res)).resolves.toBe(
      "Provide only one of job or suffix, not both",
    );
    expect(fetchCatalog).not.toHaveBeenCalled();
  });

  it.each(["E2E-GCP", "-leading", "trailing-", "has_underscore", "a b"])(
    "rejects the malformed suffix %j",
    async (suffix) => {
      const res = await GET(
        request(
          `repo=openshift%2Fconsole&suffix=${encodeURIComponent(suffix)}`,
        ),
      );

      expect(res.status).toBe(400);
      await expect(errorOf(res)).resolves.toBe("Invalid suffix");
      expect(fetchBuildsInWindow).not.toHaveBeenCalled();
    },
  );

  it("answers 404 when no catalog job carries the suffix", async () => {
    const res = await GET(
      request("repo=openshift%2Fconsole&suffix=e2e-cypress"),
    );

    expect(res.status).toBe(404);
    await expect(errorOf(res)).resolves.toBe(
      "No jobs found with suffix: e2e-cypress",
    );
    expect(fetchBuildsInWindow).not.toHaveBeenCalled();
  });

  it.each(["https%3A%2F%2Fexample.com", "pull-ci-openshift-console-main"])(
    "rejects the malformed job name %j",
    async (name) => {
      const res = await GET(request(`repo=openshift%2Fconsole&job=${name}`));

      expect(res.status).toBe(400);
      await expect(errorOf(res)).resolves.toBe("Invalid job name");
      expect(fetchBuildsInWindow).not.toHaveBeenCalled();
    },
  );

  it("rejects a well-formed job that is absent from the catalog", async () => {
    vi.mocked(fetchCatalog).mockResolvedValue([{ id: "main", jobs: [] }]);

    const res = await GET(request(BASE_QUERY));

    expect(res.status).toBe(400);
    await expect(errorOf(res)).resolves.toBe(`Unknown job: ${job}`);
    expect(fetchBuildsInWindow).not.toHaveBeenCalled();
  });
});

describe("bulk-prompt API aggregate mode", () => {
  const releaseJob = "pull-ci-openshift-console-release-5.1-e2e-gcp-console";

  beforeEach(() => {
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
      {
        id: "release-5.1",
        jobs: [
          {
            name: releaseJob,
            branch: "release-5.1",
            suffix: "e2e-gcp-console",
            lastRunIso: null,
          },
          {
            name: "pull-ci-openshift-console-release-5.1-e2e-cypress",
            branch: "release-5.1",
            suffix: "e2e-cypress",
            lastRunIso: null,
          },
        ],
      },
    ]);
  });

  it("fans out over every branch carrying the suffix", async () => {
    const res = await GET(
      request("repo=openshift%2Fconsole&suffix=e2e-gcp-console&days=7"),
    );

    expect(res.status).toBe(200);
    expect(fetchBuildsInWindow).toHaveBeenCalledTimes(2);
    expect(fetchBuildsInWindow).toHaveBeenCalledWith(
      expect.objectContaining({ jobName: job }),
    );
    expect(fetchBuildsInWindow).toHaveBeenCalledWith(
      expect.objectContaining({ jobName: releaseJob }),
    );
    expect(res.headers.get("Content-Disposition")).toContain(
      "bulk-triage-e2e-gcp-console-7d.md",
    );
  });

  it("aggregates under the synthetic all-branch job reference", async () => {
    await GET(
      request("repo=openshift%2Fconsole&suffix=e2e-gcp-console&days=7"),
    );

    expect(aggregate).toHaveBeenCalledWith(
      {
        branch: AGGREGATE_BRANCH,
        suffix: "e2e-gcp-console",
        name: "pull-ci-openshift-console-.*-e2e-gcp-console",
        lastRunIso: null,
      },
      [build, build],
      [run, run],
      7,
      expect.objectContaining({ repo: "openshift/console" }),
    );
  });
});

describe("bulk-prompt API upstream failures", () => {
  it("answers 502 JSON when the catalog fetch rejects", async () => {
    vi.mocked(fetchCatalog).mockRejectedValue(new Error("GCS unavailable"));

    const res = await GET(request(BASE_QUERY));

    expect(res.status).toBe(502);
    expect(res.headers.get("Content-Type")).toContain("application/json");
    await expect(errorOf(res)).resolves.toBe("GCS unavailable");
  });

  it("answers 502 JSON when the prow scrape rejects", async () => {
    vi.mocked(fetchBuildsInWindow).mockRejectedValue(new Error("prow 403"));

    const res = await GET(request(BASE_QUERY));

    expect(res.status).toBe(502);
    await expect(errorOf(res)).resolves.toBe("prow 403");
  });

  it("answers 502 JSON when a run analysis rejects", async () => {
    vi.mocked(analyzeBuild).mockRejectedValue(new Error("junit download 503"));

    const res = await GET(request(BASE_QUERY));

    expect(res.status).toBe(502);
    await expect(errorOf(res)).resolves.toBe("junit download 503");
  });

  it("answers 502 JSON when the dev-version lookup rejects", async () => {
    vi.mocked(resolveDevVersion).mockRejectedValue(new Error("GitHub 403"));

    const res = await GET(request(BASE_QUERY));

    expect(res.status).toBe(502);
    await expect(errorOf(res)).resolves.toBe("GitHub 403");
  });

  it("answers 502 JSON for a non-Error upstream rejection", async () => {
    vi.mocked(fetchBuildsInWindow).mockRejectedValue("prow exploded");

    const res = await GET(request(BASE_QUERY));

    expect(res.status).toBe(502);
    await expect(errorOf(res)).resolves.toBe("prow exploded");
  });
});
