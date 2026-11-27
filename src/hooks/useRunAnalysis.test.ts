// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { aggregate } from "@/lib/ci/aggregate";
import { REPOSITORIES } from "@/lib/ci/repository";
import type { Analysis, Build, JobRef, RunResult } from "@/lib/ci/types";
import { renderHook, unmountAll } from "./hookTestUtils";
import { useRunAnalysis } from "./useRunAnalysis";

vi.mock(import("@/lib/ci/aggregate"), () => ({
  aggregate: vi.fn<typeof aggregate>(),
}));

const repo = REPOSITORIES["openshift/console"];
const mainJob = "pull-ci-openshift-console-main-e2e-gcp-console";
const releaseJob = "pull-ci-openshift-console-release-5.1-e2e-gcp-console";
const job: JobRef = {
  name: mainJob,
  branch: "main",
  suffix: "e2e-gcp-console",
  lastRunIso: null,
};

function build(id: string, jobName: string, index: number): Build {
  return {
    id,
    jobName,
    result: "FAILURE",
    startedIso: "2026-11-20T10:00:00.000Z",
    startedMs: index,
    durationMs: 1,
    objectPrefix: `pr-logs/pull/openshift_console/1/${jobName}/${id}/`,
    prNumber: null,
    prTitle: null,
    prAuthor: null,
    baseRef: "main",
    spyglassUrl: "",
  };
}

const ids = (count: number, offset: number): string[] =>
  Array.from({ length: count }, (_, i) => String(offset + i).padStart(19, "0"));

function runResult(buildId: string): RunResult {
  return {
    buildId,
    startedIso: "2026-11-20T10:00:00.000Z",
    prowResult: "FAILURE",
    status: "analyzed",
    sourcePaths: ["junit-playwright.xml"],
    suites: [],
  };
}

interface PostedBody {
  repo: string;
  job: string;
  builds: { id: string; objectPrefix?: string }[];
  force: boolean;
}

function postedBody(init: RequestInit | undefined): PostedBody {
  const raw = typeof init?.body === "string" ? init.body : "{}";
  return JSON.parse(raw) as PostedBody;
}

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
  unmountAll();
});

describe("useRunAnalysis batch fan-out", () => {
  it("posts every build exactly once across all batches and aggregates the full run set", async () => {
    const builds = ids(20, 1).map((id, i) => build(id, mainJob, i));
    fetchMock.mockImplementation((_input, init) => {
      const body = postedBody(init);
      return Promise.resolve(
        Response.json({ results: body.builds.map((b) => runResult(b.id)) }),
      );
    });
    const analysis = { suites: [] } as unknown as Analysis;
    vi.mocked(aggregate).mockReturnValue(analysis);

    const result = renderHook(() => useRunAnalysis());
    await act(async () => {
      await result.current.run(job, builds, 14, repo, false);
    });

    expect(result.current.error).toBeNull();
    expect(result.current.loading).toBe(false);
    // 20 builds at batch size 8 → three POSTs of 8, 8, and 4 builds
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const sizes = fetchMock.mock.calls.map(
      ([, init]) => postedBody(init).builds.length,
    );
    expect(sizes).toStrictEqual([8, 8, 4]);
    // Every build was sent exactly once, under its own job name
    const posted = fetchMock.mock.calls.flatMap(([, init]) => {
      const body = postedBody(init);
      return body.builds.map((b) => `${body.job}:${b.id}`);
    });
    expect(posted).toHaveLength(20);
    expect([...posted].toSorted()).toStrictEqual(
      builds.map((b) => `${b.jobName}:${b.id}`).toSorted(),
    );
    // Full build objects are sent so ephemeral server instances can resolve
    // the GCS prefix without the /api/runs cache (cross-instance miss).
    const postedPrefixes = fetchMock.mock.calls.flatMap(([, init]) =>
      postedBody(init).builds.map((b) => `${b.id}:${b.objectPrefix}`),
    );
    expect([...postedPrefixes].toSorted()).toStrictEqual(
      builds.map((b) => `${b.id}:${b.objectPrefix}`).toSorted(),
    );
    // aggregate received the complete run set in the right shape
    expect(vi.mocked(aggregate)).toHaveBeenCalledTimes(1);
    const [[aggJob, aggBuilds, allRuns, , aggRepo]] =
      vi.mocked(aggregate).mock.calls;
    expect(aggJob).toBe(job);
    expect(aggBuilds).toBe(builds);
    expect(aggRepo).toBe(repo);
    expect(allRuns.map((r) => r.buildId).toSorted()).toStrictEqual(
      builds.map((b) => b.id).toSorted(),
    );
    expect(allRuns).toHaveLength(20);
    expect(result.current.analysis).toBe(analysis);
    expect(result.current.progress).toStrictEqual({ done: 20, total: 20 });
  });

  it("groups builds by job name so each batch posts to its own catalog entry", async () => {
    const mainIds = ids(2, 100);
    const releaseIds = ids(2, 200);
    const mainBuilds = mainIds.map((id, i) => build(id, mainJob, i));
    const releaseBuilds = releaseIds.map((id, i) => build(id, releaseJob, i));
    fetchMock.mockImplementation((_input, init) => {
      const body = postedBody(init);
      return Promise.resolve(
        Response.json({ results: body.builds.map((b) => runResult(b.id)) }),
      );
    });
    vi.mocked(aggregate).mockReturnValue({} as unknown as Analysis);

    const result = renderHook(() => useRunAnalysis());
    await act(async () => {
      await result.current.run(job, [...mainBuilds, ...releaseBuilds], 7, repo);
    });

    expect(result.current.error).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const jobsPosted = fetchMock.mock.calls.map(
      ([, init]) => postedBody(init).job,
    );
    expect(jobsPosted.toSorted()).toStrictEqual(
      [mainJob, releaseJob].toSorted(),
    );
    for (const [, init] of fetchMock.mock.calls) {
      const body = postedBody(init);
      expect(body.repo).toBe("openshift/console");
      const expected = body.job === mainJob ? mainIds : releaseIds;
      expect(body.builds.map((b) => b.id).toSorted()).toStrictEqual(
        [...expected].toSorted(),
      );
    }
  });

  it("surfaces HTTP failures as error state without aggregating", async () => {
    fetchMock.mockResolvedValue(
      Response.json({ error: "upstream" }, { status: 502 }),
    );

    const result = renderHook(() => useRunAnalysis());
    await act(async () => {
      await result.current.run(job, [build("1", mainJob, 0)], 14, repo);
    });

    expect(result.current.error).toBe("analyze: HTTP 502");
    expect(result.current.analysis).toBeNull();
    expect(result.current.loading).toBe(false);
    expect(vi.mocked(aggregate)).not.toHaveBeenCalled();
  });
});
