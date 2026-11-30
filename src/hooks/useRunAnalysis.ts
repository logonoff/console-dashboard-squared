"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { signalAborted } from "@/lib/abort";
import { aggregate } from "@/lib/ci/aggregate";
import { positiveIntEnv } from "@/lib/ci/params";
import type { Repository } from "@/lib/ci/repository";
import type { Analysis, Build, JobRef, RunResult } from "@/lib/ci/types";

const CLIENT_CONCURRENCY = positiveIntEnv(
  typeof process === "undefined"
    ? undefined
    : process.env.CI_CLIENT_CONCURRENCY,
  4,
);
const BATCH_SIZE = positiveIntEnv(
  typeof process === "undefined" ? undefined : process.env.CI_ANALYZE_BATCH,
  8,
);

export interface AnalysisProgress {
  done: number;
  total: number;
}

export interface UseRunAnalysisResult {
  analysis: Analysis | null;
  loading: boolean;
  error: string | null;
  progress: AnalysisProgress;
  run: (
    job: JobRef,
    builds: Build[],
    windowDays: number,
    repo: Repository,
    force?: boolean,
  ) => Promise<void>;
  cancel: () => void;
  reset: () => void;
}

export function useRunAnalysis(): UseRunAnalysisResult {
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<AnalysisProgress>({
    done: 0,
    total: 0,
  });
  // One controller per run(). A shared boolean would be cleared by the next
  // run(), un-cancelling the superseded one so it could still publish its
  // analysis over the newer selection's.
  const controllerRef = useRef<AbortController | null>(null);

  const cancel = useCallback(() => {
    controllerRef.current?.abort();
    controllerRef.current = null;
    setLoading(false);
  }, []);

  const reset = useCallback(() => {
    cancel();
    setAnalysis(null);
    setError(null);
    setProgress({ done: 0, total: 0 });
  }, [cancel]);

  useEffect(() => () => controllerRef.current?.abort(), []);

  const run = useCallback(
    async (
      job: JobRef,
      builds: Build[],
      windowDays: number,
      repo: Repository,
      force = false,
    ) => {
      controllerRef.current?.abort();
      const controller = new AbortController();
      controllerRef.current = controller;
      setLoading(true);
      setError(null);
      setProgress({ done: 0, total: builds.length });

      // Group builds by their jobName so each batch hits the right catalog entry.
      // In single-branch mode all builds share the same jobName — equivalent to before.
      // In aggregate mode builds from different branches go to their own job endpoint.
      const buildsByJob = new Map<string, Build[]>();
      for (const build of builds) {
        const jn = build.jobName || job.name;
        const group = buildsByJob.get(jn) ?? [];
        group.push(build);
        buildsByJob.set(jn, group);
      }

      interface Batch {
        jobName: string;
        builds: Build[];
      }
      const batches: Batch[] = [];
      for (const [jobName, jobBuilds] of buildsByJob) {
        for (let i = 0; i < jobBuilds.length; i += BATCH_SIZE) {
          batches.push({ jobName, builds: jobBuilds.slice(i, i + BATCH_SIZE) });
        }
      }

      const allRuns: RunResult[] = [];
      let done = 0;

      try {
        // Fan out batches with bounded concurrency
        let batchIdx = 0;
        const worker = async (): Promise<void> => {
          while (batchIdx < batches.length) {
            if (signalAborted(controller.signal)) {
              return;
            }
            const { jobName: batchJobName, builds: batch } = batches[batchIdx];
            batchIdx += 1;
            const res = await fetch("/api/analyze", {
              method: "POST",
              signal: controller.signal,
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                repo: repo.repo,
                job: batchJobName,
                // Send the full build objects so the server doesn't need the
                // cache to resolve objectPrefix — Vercel instances are ephemeral
                // and the /api/runs cache may not be shared with /api/analyze.
                builds: batch.map((b) => ({
                  id: b.id,
                  result: b.result,
                  objectPrefix: b.objectPrefix,
                  startedIso: b.startedIso,
                  startedMs: b.startedMs,
                  durationMs: b.durationMs,
                  prNumber: b.prNumber,
                  prTitle: b.prTitle,
                  prAuthor: b.prAuthor,
                  baseRef: b.baseRef,
                  spyglassUrl: b.spyglassUrl,
                  jobName: batchJobName,
                })),
                force,
              }),
            });
            if (!res.ok) {
              throw new Error(`analyze: HTTP ${res.status}`);
            }
            const data = (await res.json()) as { results: RunResult[] };
            if (signalAborted(controller.signal)) {
              return;
            }
            for (const r of data.results) {
              allRuns.push(r);
            }
            done += batch.length;
            setProgress({ done, total: builds.length });
          }
        };

        const workers = Array.from(
          { length: Math.min(CLIENT_CONCURRENCY, batches.length) },
          () => worker(),
        );
        await Promise.all(workers);

        if (!signalAborted(controller.signal)) {
          setAnalysis(aggregate(job, builds, allRuns, windowDays, repo));
        }
      } catch (err) {
        if (!signalAborted(controller.signal)) {
          setError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        // Only the newest run owns the spinner; a superseded one must not
        // clear it while the run that replaced it is still fetching.
        if (controllerRef.current === controller) {
          setLoading(false);
        }
      }
    },
    [],
  );

  return { analysis, loading, error, progress, run, cancel, reset };
}
