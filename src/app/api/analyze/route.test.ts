import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Cache } from "@/lib/cache";
import { fetchCatalog } from "@/lib/ci/catalog";
import { loadRunResult } from "@/lib/ci/runService";
import type { BranchEntry, RunResult } from "@/lib/ci/types";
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
vi.mock(import("@/lib/ci/catalog"), () => ({
  fetchCatalog: vi.fn<typeof fetchCatalog>(),
}));
vi.mock(import("@/lib/ci/runService"), () => ({
  loadRunResult: vi.fn<typeof loadRunResult>(),
}));

const job = "pull-ci-openshift-console-main-e2e-gcp-console";
const buildId = "2110003893407584256";
const objectPrefix = `pr-logs/pull/openshift_console/17379/${job}/${buildId}/`;

const buildEntry = {
  id: buildId,
  objectPrefix,
  result: "FAILURE",
  startedIso: "2026-10-13T13:45:40.000Z",
  startedMs: 1_791_899_140_000,
  durationMs: 2500,
  prNumber: 17_379,
  prTitle: "Fix the masthead",
  prAuthor: "someone",
  baseRef: "main",
  spyglassUrl: "https://prow.ci.openshift.org/view/gs/x",
};
const body = { repo: "openshift/console", job, builds: [buildEntry] };

const run: RunResult = {
  buildId,
  startedIso: buildEntry.startedIso,
  prowResult: "FAILURE",
  status: "analyzed",
  sourcePaths: ["artifacts/e2e-gcp-console/junit-playwright.xml"],
  suites: [],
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

function rawRequest(payload: string): Request {
  return new Request("http://localhost/api/analyze", {
    method: "POST",
    body: payload,
  });
}

function request(data: unknown): Request {
  return rawRequest(JSON.stringify(data));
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
  vi.mocked(loadRunResult).mockResolvedValue(run);
});

describe("analyze API body parsing", () => {
  it.each([
    ["a literal null body", "null"],
    ["a top-level array", "[]"],
    ["a bare JSON string", '"openshift/console"'],
    ["a JSON number", "42"],
    ["a non-JSON payload", "not json at all"],
    ["an empty body", ""],
  ])("answers 400 Invalid JSON for %s", async (_label, payload) => {
    const res = await POST(rawRequest(payload));

    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toStrictEqual({ error: "Invalid JSON" });
    expect(fetchCatalog).not.toHaveBeenCalled();
    expect(loadRunResult).not.toHaveBeenCalled();
  });
});

describe("analyze API input validation", () => {
  it.each(["constructor", "__proto__", "toString", "openshift/missing", ""])(
    "rejects the unknown repo %j with 400",
    async (repo) => {
      const res = await POST(request({ ...body, repo }));

      expect(res.status).toBe(400);
      await expect(errorOf(res)).resolves.toBe(`Unknown repo "${repo}"`);
      expect(fetchCatalog).not.toHaveBeenCalled();
    },
  );

  it("rejects a request with no repo at all", async () => {
    const res = await POST(request({ job, builds: [] }));

    expect(res.status).toBe(400);
    await expect(errorOf(res)).resolves.toBe('Unknown repo ""');
  });

  it.each([
    "https://example.com",
    "pull-ci-openshift-console-main",
    "pull-ci-openshift-other-main-e2e",
    "",
  ])("rejects the malformed job name %j", async (name) => {
    const res = await POST(request({ ...body, job: name }));

    expect(res.status).toBe(400);
    await expect(errorOf(res)).resolves.toBe("Invalid job name");
    expect(fetchCatalog).not.toHaveBeenCalled();
  });

  it("rejects a batch larger than the cap", async () => {
    const res = await POST(
      request({
        ...body,
        builds: Array.from({ length: 9 }, () => buildEntry),
      }),
    );

    expect(res.status).toBe(400);
    await expect(errorOf(res)).resolves.toBe(
      "builds must be an array of at most 8 items",
    );
    expect(loadRunResult).not.toHaveBeenCalled();
  });

  it("rejects a builds value that is not an array", async () => {
    const res = await POST(request({ ...body, builds: "all of them" }));

    expect(res.status).toBe(400);
    await expect(errorOf(res)).resolves.toBe(
      "builds must be an array of at most 8 items",
    );
  });

  it.each([null, "a build", 5, false])(
    "rejects the non-object build entry %j",
    async (entry) => {
      const res = await POST(request({ ...body, builds: [entry] }));

      expect(res.status).toBe(400);
      await expect(errorOf(res)).resolves.toBe("Invalid build object");
    },
  );

  it.each([
    "12345",
    "21100038934075842560000000000",
    "2110003893407584256a",
    "",
  ])("rejects the invalid build id %j", async (id) => {
    const res = await POST(
      request({ ...body, builds: [{ ...buildEntry, id }] }),
    );

    expect(res.status).toBe(400);
    await expect(errorOf(res)).resolves.toBe(`Invalid buildId: ${id}`);
  });

  it("rejects a non-string build id without coercing it", async () => {
    const res = await POST(
      request({ ...body, builds: [{ ...buildEntry, id: Number(buildId) }] }),
    );

    expect(res.status).toBe(400);
    await expect(errorOf(res)).resolves.toBe("Invalid buildId: ");
  });
});

describe("analyze API objectPrefix forgery guard", () => {
  it.each([
    [
      "a job segment that disagrees with the validated job",
      "pr-logs/pull/openshift_console/1/some-other-job/999/",
    ],
    [
      "a build-id segment that disagrees with the validated id",
      `pr-logs/pull/openshift_console/17379/${job}/2110003893407584999/`,
    ],
    [
      "a traversal suffix",
      `pr-logs/pull/openshift_console/17379/${job}/${buildId}/../`,
    ],
    [
      "a foreign bucket path",
      `pr-logs/pull/openshift_other/1/${job}/${buildId}/`,
    ],
    ["an absent prefix", ""],
  ])("rejects %s", async (_label, prefix) => {
    const res = await POST(
      request({
        ...body,
        builds: [{ ...buildEntry, objectPrefix: prefix }],
      }),
    );

    expect(res.status).toBe(400);
    await expect(errorOf(res)).resolves.toBe(`Invalid objectPrefix: ${prefix}`);
    expect(fetchCatalog).not.toHaveBeenCalled();
    expect(loadRunResult).not.toHaveBeenCalled();
  });

  it("accepts a prefix whose job and build-id segments both match", async () => {
    const res = await POST(request(body));

    expect(res.status).toBe(200);
    expect(loadRunResult).toHaveBeenCalledWith(
      expect.objectContaining({ id: buildId, jobName: job, objectPrefix }),
      false,
    );
  });
});

describe("analyze API prow result validation", () => {
  it.each([123, "BOGUS", { name: "SUCCESS" }, ["SUCCESS"], true])(
    "rejects the prow result %j",
    async (result) => {
      const res = await POST(
        request({ ...body, builds: [{ ...buildEntry, result }] }),
      );

      expect(res.status).toBe(400);
      await expect(errorOf(res)).resolves.toBe(
        `Invalid prow result: ${JSON.stringify(result)}`,
      );
    },
  );

  it.each(["SUCCESS", "FAILURE", "PENDING", "ABORTED", "ERROR"] as const)(
    "accepts the prow result %s",
    async (result) => {
      const res = await POST(
        request({ ...body, builds: [{ ...buildEntry, result }] }),
      );

      expect(res.status).toBe(200);
      expect(loadRunResult).toHaveBeenCalledWith(
        expect.objectContaining({ result }),
        false,
      );
    },
  );

  it.each([
    ["an absent", undefined],
    ["a null", null],
  ])("defaults %s result to FAILURE", async (_label, result) => {
    const entry: Record<string, unknown> = { ...buildEntry, result };
    if (result === undefined) {
      delete entry.result;
    }

    const res = await POST(request({ ...body, builds: [entry] }));

    expect(res.status).toBe(200);
    expect(loadRunResult).toHaveBeenCalledWith(
      expect.objectContaining({ result: "FAILURE" }),
      false,
    );
  });
});

describe("analyze API catalog guard and analysis", () => {
  it("rejects a job that is absent from the catalog", async () => {
    vi.mocked(fetchCatalog).mockResolvedValue([{ id: "main", jobs: [] }]);

    const res = await POST(request(body));

    expect(res.status).toBe(400);
    await expect(errorOf(res)).resolves.toBe(`Unknown job: ${job}`);
    expect(loadRunResult).not.toHaveBeenCalled();
  });

  it("analyzes an empty batch without touching the run loader", async () => {
    const res = await POST(request({ repo: "openshift/console", job }));

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toStrictEqual({ results: [] });
    expect(loadRunResult).not.toHaveBeenCalled();
  });

  it("returns the analyzed results for a valid batch", async () => {
    const res = await POST(request(body));

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toStrictEqual({ results: [run] });
  });

  it("normalizes absent optional build fields instead of coercing them", async () => {
    await POST(
      request({
        repo: "openshift/console",
        job,
        builds: [
          {
            id: buildId,
            objectPrefix,
            prNumber: "17379",
            prTitle: 42,
            prAuthor: false,
          },
        ],
      }),
    );

    expect(loadRunResult).toHaveBeenCalledWith(
      {
        id: buildId,
        jobName: job,
        result: "FAILURE",
        startedIso: "",
        startedMs: 0,
        durationMs: 0,
        prNumber: null,
        prTitle: null,
        prAuthor: null,
        baseRef: "",
        objectPrefix,
        spyglassUrl: "",
      },
      false,
    );
  });

  it("forwards the force flag to the run loader", async () => {
    const res = await POST(request({ ...body, force: true }));

    expect(res.status).toBe(200);
    expect(loadRunResult).toHaveBeenCalledWith(expect.anything(), true);
  });

  it("answers 502 when the analysis pool fails", async () => {
    vi.mocked(loadRunResult).mockRejectedValue(new Error("GCS unavailable"));

    const res = await POST(request(body));

    expect(res.status).toBe(502);
    await expect(res.json()).resolves.toStrictEqual({
      error: "GCS unavailable",
    });
  });

  it("answers 502 when the catalog lookup fails", async () => {
    vi.mocked(fetchCatalog).mockRejectedValue(new Error("catalog down"));

    const res = await POST(request(body));

    expect(res.status).toBe(502);
    await expect(errorOf(res)).resolves.toBe("catalog down");
  });
});
