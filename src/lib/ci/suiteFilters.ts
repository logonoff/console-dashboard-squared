/**
 * Shared suite-visibility rules.
 *
 * The dashboard filter switches (ControlBar) and the bulk triage prompt must
 * always agree on which suites are visible, so the rules live here instead of
 * being inlined in each view. The switch defaults are "hidden" for low-sample
 * and ci-operator suites — the same defaults the bulk-prompt route applies.
 */
import type { SuiteStat } from "./types";

/** Suites with fewer runs than this are low-sample. */
export const LOW_SAMPLE_MIN_RUNS = 3;

/** Suites with fewer unhealthy PRs than this track a single PR's change. */
export const LOW_SAMPLE_MIN_PRS = 2;

/**
 * True when a suite has too little signal to be actionable on its own:
 * fewer than 3 runs, all of its unhealthy runs come from a single PR, or it
 * is healthy (no unhealthy runs at all → 0 PRs).
 */
export function isLowSampleSuite(s: SuiteStat): boolean {
  return (
    s.appearedIn < LOW_SAMPLE_MIN_RUNS || s.distinctPRs < LOW_SAMPLE_MIN_PRS
  );
}

/**
 * True for ci-operator step graph results (clone, build, infrastructure
 * steps) — not test suites.
 */
export function isCiStepSuite(s: SuiteStat): boolean {
  return s.origin === "ci-operator";
}

/** True when the QE agent proposed a fix patch for this suite (even unverified). */
export function hasQeAgentFix(s: SuiteStat): boolean {
  return (s.qeAgent?.patchRuns ?? 0) > 0;
}
