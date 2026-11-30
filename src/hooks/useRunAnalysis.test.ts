// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { aggregate } from "@/lib/ci/aggregate";
import { REPOSITORIES } from "@/lib/ci/repository";
import type { Analysis, Build, JobRef, RunResult } from "@/lib/ci/types";
import { flush, flushAsync, renderHook, unmountAll } from "@/testing/render";
import { useRunAnalysis } from "./useRunAnalysis";
import { defined } from "@/testing/defined";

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

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const okResults = (init: RequestInit | undefined): Response =>
  Response.json({
    results: postedBody(init).builds.map((b) => runResult(b.id)),
  });

const fetchMock = vi.fn<typeof fetch>();

/** The AbortSignal handed to the n-th `/api/analyze` call. */
function signalOf(call: number): AbortSignal {
  const [, init] = fetchMock.mock.calls[call];
  return defined(defined(init, `call ${call} init`).signal, "signal");
}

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

  it("stringifies a rejection that is not an Error", async () => {
    fetchMock.mockRejectedValue("socket hang up");

    const result = renderHook(() => useRunAnalysis());
    await act(async () => {
      await result.current.run(job, [build("1", mainJob, 0)], 14, repo);
    });

    expect(result.current.error).toBe("socket hang up");
    expect(result.current.analysis).toBeNull();
  });

  it("posts builds with no job name of their own under the selected job", async () => {
    fetchMock.mockImplementation((_input, init) =>
      Promise.resolve(okResults(init)),
    );
    vi.mocked(aggregate).mockReturnValue({} as unknown as Analysis);
    const anonymous = { ...build(ids(1, 50)[0], mainJob, 0), jobName: "" };

    const result = renderHook(() => useRunAnalysis());
    await act(async () => {
      await result.current.run(job, [anonymous], 14, repo);
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(postedBody(fetchMock.mock.calls[0][1]).job).toBe(job.name);
  });
});

describe("superseded runs, cancellation and reset", () => {
  it("keeps the newer run's analysis when a superseded run settles afterwards", async () => {
    const first = deferred<Response>();
    const second = deferred<Response>();
    fetchMock
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const analysisA = { id: "A" } as unknown as Analysis;
    const analysisB = { id: "B" } as unknown as Analysis;

    const result = renderHook(() => useRunAnalysis());
    let runA!: Promise<void>;
    let runB!: Promise<void>;
    flush(() => {
      runA = result.current.run(
        job,
        [build(ids(1, 10)[0], mainJob, 0)],
        14,
        repo,
      );
    });
    flush(() => {
      runB = result.current.run(
        job,
        [build(ids(1, 20)[0], mainJob, 1)],
        14,
        repo,
      );
    });
    expect(signalOf(0).aborted).toBe(true);

    vi.mocked(aggregate).mockReturnValue(analysisB);
    await flushAsync(async () => {
      second.resolve(okResults(fetchMock.mock.calls[1][1]));
      await runB;
    });
    expect(result.current.analysis).toBe(analysisB);

    vi.mocked(aggregate).mockReturnValue(analysisA);
    await flushAsync(async () => {
      first.resolve(okResults(fetchMock.mock.calls[0][1]));
      await runA;
    });

    expect(result.current.analysis).toBe(analysisB);
    expect(vi.mocked(aggregate)).toHaveBeenCalledTimes(1);
  });

  it("leaves the spinner on when a superseded run settles mid-flight", async () => {
    const first = deferred<Response>();
    const second = deferred<Response>();
    fetchMock
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    vi.mocked(aggregate).mockReturnValue({} as unknown as Analysis);

    const result = renderHook(() => useRunAnalysis());
    let runA!: Promise<void>;
    let runB!: Promise<void>;
    flush(() => {
      runA = result.current.run(
        job,
        [build(ids(1, 10)[0], mainJob, 0)],
        14,
        repo,
      );
    });
    flush(() => {
      runB = result.current.run(
        job,
        [build(ids(1, 20)[0], mainJob, 1)],
        14,
        repo,
      );
    });

    await flushAsync(async () => {
      first.resolve(okResults(fetchMock.mock.calls[0][1]));
      await runA;
    });
    expect(result.current.loading).toBe(true);
    expect(result.current.analysis).toBeNull();

    await flushAsync(async () => {
      second.resolve(okResults(fetchMock.mock.calls[1][1]));
      await runB;
    });
    expect(result.current.loading).toBe(false);
  });

  it("cancel aborts the in-flight analyze request and stops the spinner", async () => {
    const pending = deferred<Response>();
    fetchMock.mockReturnValue(pending.promise);

    const result = renderHook(() => useRunAnalysis());
    let run!: Promise<void>;
    flush(() => {
      run = result.current.run(
        job,
        [build(ids(1, 30)[0], mainJob, 0)],
        14,
        repo,
      );
    });
    expect(result.current.loading).toBe(true);
    expect(signalOf(0).aborted).toBe(false);

    flush(() => {
      result.current.cancel();
    });
    expect(signalOf(0).aborted).toBe(true);
    expect(result.current.loading).toBe(false);

    await flushAsync(async () => {
      pending.resolve(okResults(fetchMock.mock.calls[0][1]));
      await run;
    });
    expect(result.current.analysis).toBeNull();
    expect(result.current.error).toBeNull();
    expect(vi.mocked(aggregate)).not.toHaveBeenCalled();
  });

  it("stops the queued batches as soon as a run is cancelled", async () => {
    const builds = ids(16, 400).map((id, i) => build(id, mainJob, i));
    const result = renderHook(() => useRunAnalysis());
    fetchMock.mockImplementation((_input, init) => {
      if (fetchMock.mock.calls.length === 1) {
        result.current.cancel();
      }
      return Promise.resolve(okResults(init));
    });

    await act(async () => {
      await result.current.run(job, builds, 14, repo);
    });

    // The second worker finds the signal aborted before it posts its batch.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.current.analysis).toBeNull();
    expect(result.current.error).toBeNull();
    expect(result.current.loading).toBe(false);
    expect(vi.mocked(aggregate)).not.toHaveBeenCalled();
  });

  it("aborts the in-flight analyze request when the hook unmounts", async () => {
    const pending = deferred<Response>();
    fetchMock.mockReturnValue(pending.promise);

    const result = renderHook(() => useRunAnalysis());
    let run!: Promise<void>;
    flush(() => {
      run = result.current.run(
        job,
        [build(ids(1, 40)[0], mainJob, 0)],
        14,
        repo,
      );
    });
    expect(signalOf(0).aborted).toBe(false);

    unmountAll();
    expect(signalOf(0).aborted).toBe(true);

    await flushAsync(async () => {
      pending.resolve(okResults(fetchMock.mock.calls[0][1]));
      await run;
    });
    expect(vi.mocked(aggregate)).not.toHaveBeenCalled();
  });

  it("reports no error for a request that fails after cancellation", async () => {
    const result = renderHook(() => useRunAnalysis());
    fetchMock.mockImplementation(() => {
      result.current.cancel();
      return Promise.reject(new Error("The user aborted a request."));
    });

    await act(async () => {
      await result.current.run(
        job,
        [build(ids(1, 80)[0], mainJob, 0)],
        14,
        repo,
      );
    });

    expect(result.current.error).toBeNull();
    expect(result.current.analysis).toBeNull();
    expect(result.current.loading).toBe(false);
  });

  it("reset clears the analysis, the error and the progress", async () => {
    fetchMock.mockImplementation((_input, init) =>
      Promise.resolve(okResults(init)),
    );
    vi.mocked(aggregate).mockReturnValue({} as unknown as Analysis);

    const result = renderHook(() => useRunAnalysis());
    await act(async () => {
      await result.current.run(
        job,
        [build(ids(1, 60)[0], mainJob, 0)],
        14,
        repo,
      );
    });
    expect(result.current.analysis).not.toBeNull();
    expect(result.current.progress).toStrictEqual({ done: 1, total: 1 });

    fetchMock.mockResolvedValue(Response.json({}, { status: 503 }));
    await act(async () => {
      await result.current.run(
        job,
        [build(ids(1, 70)[0], mainJob, 0)],
        14,
        repo,
      );
    });
    expect(result.current.error).toBe("analyze: HTTP 503");
    expect(result.current.analysis).not.toBeNull();

    flush(() => {
      result.current.reset();
    });

    expect(result.current.analysis).toBeNull();
    expect(result.current.error).toBeNull();
    expect(result.current.progress).toStrictEqual({ done: 0, total: 0 });
    expect(result.current.loading).toBe(false);
  });
});

describe("fan-out configuration without a process global", () => {
  it("keeps the default batch size when process is unavailable", async () => {
    const nodeProcess = globalThis.process;
    vi.resetModules();
    Reflect.deleteProperty(globalThis, "process");
    let hook: typeof useRunAnalysis;
    try {
      ({ useRunAnalysis: hook } = await import("./useRunAnalysis"));
    } finally {
      globalThis.process = nodeProcess;
    }
    fetchMock.mockImplementation((_input, init) =>
      Promise.resolve(okResults(init)),
    );

    const result = renderHook(() => hook());
    await act(async () => {
      await result.current.run(
        job,
        ids(12, 500).map((id, i) => build(id, mainJob, i)),
        14,
        repo,
      );
    });

    expect(result.current.error).toBeNull();
    const sizes = fetchMock.mock.calls.map(
      ([, init]) => postedBody(init).builds.length,
    );
    expect(sizes).toStrictEqual([8, 4]);
  });
});
