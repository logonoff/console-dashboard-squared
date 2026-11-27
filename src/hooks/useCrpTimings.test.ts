// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Build, CrpTimingResult } from "@/lib/ci/types";
import { renderHook, unmountAll } from "./hookTestUtils";
import { useCrpTimings } from "./useCrpTimings";

const mainJob = "pull-ci-openshift-console-main-e2e-gcp-console";
const releaseJob = "pull-ci-openshift-console-release-5.1-e2e-gcp-console";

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

function timingResult(buildId: string): CrpTimingResult {
  return { buildId, status: "no-artifact", attempts: [] };
}

interface PostedBody {
  repo: string;
  job: string;
  builds: { id: string }[];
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

describe("useCrpTimings batch fan-out", () => {
  it("batches per job, posts every build exactly once, and completes the analysis", async () => {
    const mainIds = ids(12, 1);
    const releaseIds = ids(8, 100);
    const builds = [
      ...mainIds.map((id, i) => build(id, mainJob, i)),
      ...releaseIds.map((id, i) => build(id, releaseJob, i)),
    ];
    fetchMock.mockImplementation((_input, init) => {
      const body = postedBody(init);
      return Promise.resolve(
        Response.json({
          results: body.builds.map((b) => timingResult(b.id)),
        }),
      );
    });

    const result = renderHook(() => useCrpTimings());
    const completed = await act(async () => result.current.run(builds, true));

    // 12 main builds → 8 + 4, 8 release builds → 8
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const sizes = fetchMock.mock.calls.map(
      ([, init]) => postedBody(init).builds.length,
    );
    expect(sizes).toStrictEqual([8, 4, 8]);
    const posted = fetchMock.mock.calls.flatMap(([, init]) => {
      const body = postedBody(init);
      expect(body.repo).toBe("openshift/console");
      expect(body.force).toBe(true);
      return body.builds.map((b) => `${body.job}:${b.id}`);
    });
    expect(posted).toHaveLength(20);
    expect([...posted].toSorted()).toStrictEqual(
      builds.map((b) => `${b.jobName}:${b.id}`).toSorted(),
    );

    expect(completed).not.toBeNull();
    expect(completed?.builds).toBe(builds);
    expect(completed?.results.map((r) => r.buildId).toSorted()).toStrictEqual(
      builds.map((b) => b.id).toSorted(),
    );
    expect(result.current.analysis).toBe(completed);
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBeNull();
    expect(result.current.progress).toStrictEqual({ done: 20, total: 20 });
  });

  it("surfaces upstream errors, aborts, and returns null", async () => {
    fetchMock.mockResolvedValue(
      Response.json({ error: "HTTP 403" }, { status: 502 }),
    );

    const result = renderHook(() => useCrpTimings());
    const completed = await act(async () =>
      result.current.run([build("1", mainJob, 0)], false),
    );

    expect(completed).toBeNull();
    expect(result.current.analysis).toBeNull();
    expect(result.current.error).toBe("HTTP 403");
    expect(result.current.loading).toBe(false);
  });

  it("reset clears a completed analysis", async () => {
    fetchMock.mockImplementation((_input, init) => {
      const body = postedBody(init);
      return Promise.resolve(
        Response.json({
          results: body.builds.map((b) => timingResult(b.id)),
        }),
      );
    });

    const result = renderHook(() => useCrpTimings());
    await act(async () => {
      await result.current.run([build("1", mainJob, 0)], false);
    });
    expect(result.current.analysis).not.toBeNull();

    act(() => {
      result.current.reset();
    });
    expect(result.current.analysis).toBeNull();
    expect(result.current.error).toBeNull();
  });
});
