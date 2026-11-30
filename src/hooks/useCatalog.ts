"use client";

import { useEffect, useState } from "react";
import type { Repository } from "@/lib/ci/repository";
import type { BranchEntry, JobRef } from "@/lib/ci/types";

export interface CatalogState {
  branches: BranchEntry[];
  loading: boolean;
  error: string | null;
}

interface FetchState<T> {
  /** Dependency combination the payload belongs to; mismatch means stale. */
  key: string;
  payload: T | null;
  error: string | null;
}

function useFetch<T>(key: string, url: string): FetchState<T> {
  const [state, setState] = useState<FetchState<T>>({
    key,
    payload: null,
    error: null,
  });

  useEffect(() => {
    // Empty key = no fetch (e.g. useJobs with no branch selected).
    if (!key) {
      return () => {};
    }
    let cancelled = false;
    fetch(url)
      .then(async (r) => {
        // The catalog routes answer 4xx/5xx with { error }. Accepting that
        // body as a payload would report "not loading, nothing found" and
        // leave the dashboard with an empty branch picker and no message.
        const data = (await r.json()) as T & { error?: string };
        if (!r.ok || typeof data.error === "string") {
          throw new Error(data.error ?? `HTTP ${r.status}`);
        }
        return data;
      })
      .then((data) => {
        if (!cancelled) {
          setState({ key, payload: data, error: null });
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setState({
            key,
            payload: null,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [key, url]);

  return state.key === key ? state : { key, payload: null, error: null };
}

function isLoading<T>(state: FetchState<T>): boolean {
  return state.payload === null && state.error === null;
}

export function useCatalog(repo: Repository): CatalogState {
  const state = useFetch<{ branches?: BranchEntry[] }>(
    repo.repo,
    `/api/branches?repo=${encodeURIComponent(repo.repo)}`,
  );
  return {
    branches: state.payload?.branches ?? [],
    loading: isLoading(state),
    error: state.error,
  };
}

export function useJobs(
  branch: string | null,
  repo: Repository,
): {
  jobs: JobRef[];
  loading: boolean;
  error: string | null;
} {
  const key = branch ? `${repo.repo}\n${branch}` : "";
  const state = useFetch<{ jobs?: JobRef[] }>(
    key,
    `/api/jobs?branch=${encodeURIComponent(branch ?? "")}&repo=${encodeURIComponent(repo.repo)}`,
  );
  if (!branch) {
    return { jobs: [], loading: false, error: null };
  }
  return {
    jobs: state.payload?.jobs ?? [],
    loading: isLoading(state),
    error: state.error,
  };
}
