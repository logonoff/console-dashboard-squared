// @vitest-environment jsdom
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { REPOSITORIES, type Repository } from "@/lib/ci/repository";
import type { BranchEntry, JobRef } from "@/lib/ci/types";
import { flushAsync, render, renderHook, unmountAll } from "@/testing/render";
import { type CatalogState, useCatalog, useJobs } from "./useCatalog";

const consoleRepo = REPOSITORIES["openshift/console"];
const operatorRepo = REPOSITORIES["openshift/console-operator"];

const jobRef = (name: string, branch: string): JobRef => ({
  name,
  branch,
  suffix: "e2e-gcp-console",
  lastRunIso: "2026-11-24T10:00:00Z",
});

const branchEntry = (id: string): BranchEntry => ({
  id,
  jobs: [jobRef(`pull-ci-openshift-console-${id}-e2e-gcp-console`, id)],
});

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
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

describe("branch catalog fetch states", () => {
  it("reports loading with an empty list until the response resolves", async () => {
    const pending = deferred<Response>();
    fetchMock.mockReturnValue(pending.promise);

    const result = renderHook(() => useCatalog(consoleRepo));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/branches?repo=openshift%2Fconsole",
    );
    expect(result.current.loading).toBe(true);
    expect(result.current.branches).toStrictEqual([]);
    expect(result.current.error).toBeNull();

    const branches = [branchEntry("main"), branchEntry("release-5.1")];
    await flushAsync(() => {
      pending.resolve(Response.json({ branches }));
    });

    expect(result.current.loading).toBe(false);
    expect(result.current.branches).toStrictEqual(branches);
    expect(result.current.error).toBeNull();
  });

  it("treats a payload without a branches array as an empty catalog", async () => {
    fetchMock.mockResolvedValue(Response.json({}));

    const result = renderHook(() => useCatalog(consoleRepo));
    await flushAsync();

    expect(result.current.branches).toStrictEqual([]);
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it("surfaces a rejected request as an error and stops loading", async () => {
    fetchMock.mockRejectedValue(new Error("Failed to fetch"));

    const result = renderHook(() => useCatalog(consoleRepo));
    await flushAsync();

    expect(result.current.error).toBe("Failed to fetch");
    expect(result.current.loading).toBe(false);
    expect(result.current.branches).toStrictEqual([]);
  });

  it("stringifies a rejection that is not an Error", async () => {
    fetchMock.mockRejectedValue("socket hang up");

    const result = renderHook(() => useCatalog(consoleRepo));
    await flushAsync();

    expect(result.current.error).toBe("socket hang up");
    expect(result.current.loading).toBe(false);
  });

  it("rejects an error body on a non-ok response instead of accepting it as a payload", async () => {
    fetchMock.mockResolvedValue(
      Response.json({ error: "GCS 403" }, { status: 502 }),
    );

    const result = renderHook(() => useCatalog(consoleRepo));
    await flushAsync();

    expect(result.current.error).toBe("GCS 403");
    expect(result.current.loading).toBe(false);
    expect(result.current.branches).toStrictEqual([]);
  });

  it("falls back to the status code when a non-ok response carries no message", async () => {
    fetchMock.mockResolvedValue(Response.json({}, { status: 500 }));

    const result = renderHook(() => useCatalog(consoleRepo));
    await flushAsync();

    expect(result.current.error).toBe("HTTP 500");
    expect(result.current.loading).toBe(false);
    expect(result.current.branches).toStrictEqual([]);
  });

  it("rejects an error body carried by a 200 response", async () => {
    fetchMock.mockResolvedValue(
      Response.json({ error: "catalog unavailable", branches: [] }),
    );

    const result = renderHook(() => useCatalog(consoleRepo));
    await flushAsync();

    expect(result.current.error).toBe("catalog unavailable");
    expect(result.current.loading).toBe(false);
    expect(result.current.branches).toStrictEqual([]);
  });
});

describe("stale response handling when the repository changes", () => {
  const latest = { current: null as CatalogState | null };
  function Probe({ repo }: { repo: Repository }) {
    latest.current = useCatalog(repo);
    return null;
  }

  it("discards the response for the repository that is no longer selected", async () => {
    const first = deferred<Response>();
    const second = deferred<Response>();
    fetchMock
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);

    const view = render(createElement(Probe, { repo: consoleRepo }));
    expect(latest.current?.loading).toBe(true);

    view.rerender(createElement(Probe, { repo: operatorRepo }));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenLastCalledWith(
      "/api/branches?repo=openshift%2Fconsole-operator",
    );
    expect(latest.current?.loading).toBe(true);
    expect(latest.current?.branches).toStrictEqual([]);

    await flushAsync(() => {
      first.resolve(Response.json({ branches: [branchEntry("main")] }));
    });
    expect(latest.current?.branches).toStrictEqual([]);
    expect(latest.current?.loading).toBe(true);
    expect(latest.current?.error).toBeNull();

    const operatorBranches = [branchEntry("release-5.0")];
    await flushAsync(() => {
      second.resolve(Response.json({ branches: operatorBranches }));
    });
    expect(latest.current?.branches).toStrictEqual(operatorBranches);
    expect(latest.current?.loading).toBe(false);
  });

  it("swallows a rejection belonging to the repository that is no longer selected", async () => {
    const first = deferred<Response>();
    const second = deferred<Response>();
    fetchMock
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);

    const view = render(createElement(Probe, { repo: consoleRepo }));
    view.rerender(createElement(Probe, { repo: operatorRepo }));

    await flushAsync(() => {
      first.reject(new Error("console branches failed"));
    });
    expect(latest.current?.error).toBeNull();
    expect(latest.current?.loading).toBe(true);

    await flushAsync(() => {
      second.resolve(Response.json({ branches: [] }));
    });
    expect(latest.current?.error).toBeNull();
    expect(latest.current?.loading).toBe(false);
  });
});

describe("job catalog fetch states", () => {
  it("issues no request and reports an empty list with no branch selected", () => {
    const result = renderHook(() => useJobs(null, consoleRepo));

    expect(result.current).toStrictEqual({
      jobs: [],
      loading: false,
      error: null,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("loads the jobs of the selected branch", async () => {
    const pending = deferred<Response>();
    fetchMock.mockReturnValue(pending.promise);

    const result = renderHook(() => useJobs("release-5.1", consoleRepo));

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/jobs?branch=release-5.1&repo=openshift%2Fconsole",
    );
    expect(result.current.loading).toBe(true);
    expect(result.current.jobs).toStrictEqual([]);

    const jobs = [
      jobRef(
        "pull-ci-openshift-console-release-5.1-e2e-gcp-console",
        "release-5.1",
      ),
    ];
    await flushAsync(() => {
      pending.resolve(Response.json({ jobs }));
    });

    expect(result.current.jobs).toStrictEqual(jobs);
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it("treats a payload without a jobs array as an empty list", async () => {
    fetchMock.mockResolvedValue(Response.json({}));

    const result = renderHook(() => useJobs("main", consoleRepo));
    await flushAsync();

    expect(result.current.jobs).toStrictEqual([]);
    expect(result.current.loading).toBe(false);
  });

  it("surfaces an error body from the jobs route instead of a silent empty list", async () => {
    fetchMock.mockResolvedValue(
      Response.json({ error: "unknown branch" }, { status: 400 }),
    );

    const result = renderHook(() => useJobs("main", consoleRepo));
    await flushAsync();

    expect(result.current.error).toBe("unknown branch");
    expect(result.current.loading).toBe(false);
    expect(result.current.jobs).toStrictEqual([]);
  });
});
