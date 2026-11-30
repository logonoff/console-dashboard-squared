<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

---

# CI Watcher — OpenShift prow junit failure heatmap

Read-only dashboard for analyzing flaky/failing junit test suites across OpenShift CI prow runs for a given `openshift` repository using Prow.

## What it does

1. Fetches release branches and prow jobs **dynamically** from GCS — no hardcoded lists. Job names change across branches (e.g. `e2e-playwright` became `e2e-gcp-console` in release-5.0+; `e2e-cypress` is replacing the old cypress-based `e2e-gcp-console` and is pending removal). The GCS directory listing is historical, so retired jobs still appear — they are shown with a stale `lastRunIso` date.
2. Scrapes all prow runs over a configurable window (default 14 days, matching dptools `maxAge=336h`).
3. Discovers and parses junit XML artifacts using the same filename regex as `openshift/ci-search`.
4. Renders a heatmap in two views: suite × run matrix and compact per-suite grid.
5. Links each failing suite to `search.dptools.openshift.org` and generates a copy-pasteable markdown prompt instructing an LLM to triage / file OCPBUGS.
6. Detects `openshift-console-qe-agent` artifacts on console runs (manifest, fix patch, analysis, evidence), badges suites with a two-tier label, adds a "QE agent" drawer tab, a "QE-agent fixes only" table filter, and embeds proposed patches into the triage prompts.

**The app never calls an LLM.** All numbers are deterministic from junit XML or recorded CRP timing JSON.

## Stack

- **Next.js 16.3.4**, App Router, Turbopack default, `reactCompiler: true`
- **React 19**, TypeScript ^7, strict mode
- **PatternFly 6.6.1** — `@patternfly/react-core`, `@patternfly/react-icons`, `@patternfly/patternfly` (CSS), `@patternfly/react-styles`. `@patternfly/react-charts` 8.6.1 uses its ECharts entry point with the `echarts` peer installed; timing charts load on demand.
- **`fast-xml-parser` v5** — junit parsing, zero runtime deps, Vercel-safe
- **vitest v5** — unit tests (`pnpm test`; `NET=1 pnpm test` enables network-gated tests). Coverage is gated at 100% on statements, branches, functions and lines (`pnpm test:coverage`), enforced in CI.
- **Oxlint 1.95 / Oxfmt 0.80** — lint/format (`pnpm lint` / `pnpm format`). No ESLint.

## Next.js 16 conventions — must know

- `context.params` in route handlers is a **Promise** — always `await ctx.params`.
- `cookies`, `headers`, `searchParams` are all async-only (sync shim removed in v16).
- Global `PageProps<'/'>`, `LayoutProps<'/'>`, `RouteContext<'/api/…'>` helpers — no import.
- GET route handlers are **uncached by default**. No `force-dynamic` needed.
- `middleware.ts` → `proxy.ts` (nodejs runtime only). We have neither.
- `next lint` is removed; linting is Oxlint.
- Turbopack is default for `dev` and `build`. Webpack config would break the build.

## File layout

```
src/
  app/
    layout.tsx           Server Component — metadata, ThemeSync bootstrap, AppShell wrapper
    page.tsx             Server Component — renders <DashboardClient/>
    error.tsx            Client error boundary
    api/
      branches/route.ts  GET → { branches: BranchEntry[] }
      jobs/route.ts      GET ?branch= → { jobs: JobRef[] }
      runs/route.ts      GET ?job=&days= → { builds: Build[] }
      analyze/route.ts   POST { job, buildIds[≤8], force? } → { results: RunResult[] }
      crp-timings/route.ts POST Console builds[≤8] → retry-aware CRP timing results
      crp-timings/graph/route.ts GET Console timing graph → image/svg+xml
      dev-version/route.ts  GET → DevVersionResult
      bulk-prompt/route.ts  GET ?repo=&job=|suffix=&days=&force= → markdown LLM triage prompt; showLowSample/showCiSteps/qeFixesOnly mirror the ControlBar filter switches (defaults: low-sample & healthy and ci-operator suites hidden)
      preset/console-ci-watcher/route.ts GET → bulk-prompt preset (console, 7d, e2e-gcp-console suffix) + inlined CRP trend SVG fragment with an instruction to embed it
  lib/
    ci/
      types.ts           All domain types (canonical reference)
      gcs.ts             GCS JSON list API + media download; retry/backoff; size caps
      prow.ts            job-history HTML scrape, allBuilds JSON, BigInt pagination
      catalog.ts         Branch + job discovery (single GCS call)
      devVersion.ts      Resolve `main` → in-development version via GitHub branch SHAs
      artifacts.ts       JUNIT_RE + junit path filtering over a shared full recursive listing
      junit.ts           XML → SuiteResult[]; retry dedup; multi-file merge
      analyze.ts         one Build → RunResult (junit + QE-agent artifacts)
      qeAgent.ts         Console QE-agent discovery: manifest parse, patch/analysis download
      crp.ts             Console-only CRP artifact discovery under a fixed test prefix
      crpTimings.ts      CRP timing parsing and per-load statistics (milliseconds)
      crpCharts.ts       Shared chart data/options for dashboard and SVG export
      crpSvg.ts          ECharts SVG SSR rendering for graph export (no PNG path, no sharp)
      crpService.ts      Shared timing fetch/cache policy for JSON and SVG routes
      aggregate.ts       RunResult[] → SuiteStat[] + matrix cells + denominators + QE-agent join
      suiteFilters.ts    Shared suite-visibility rules (low-sample & healthy, ci-operator steps, QE fixes) — single source for views and bulk prompt
      links.ts           dptools / spyglass / JQL / GCS object URL builders
      params.ts          Query-param and env validation shared by the route handlers (HttpError, integerParam, booleanParam, positiveIntEnv, errorResponse)
      runService.ts      Shared run-result fetch/cache policy; only complete, error-free runs are cached immutably
      concurrency.ts     Bounded async worker pool
      __fixtures__/      Real junit XML files from live builds (test fixtures)
    cache/
      index.ts           LayeredCache (globalThis-pinned singleton)
      memory.ts          LRU in-memory tier
      fs.ts              Filesystem tier (self-disabling on EROFS/EACCES — Vercel-safe)
      keys.ts            Cache key builders + TTL constants
    jira/
      constants.ts       OCPBUGS field IDs, component IDs, version mapping
      prompt.ts          Deterministic markdown bug-triage prompt generator
      versions.ts        JQL version variants (X.Y.0 / X.Y.z / bare X.Y) shared by both prompts
      bulkPrompt.ts      Bulk triage prompt (suites ≥ 10% unhealthy + ControlBar filter switches via `actionableSuites`)
      qePrompt.ts        Shared QE-agent patch aggregation for prompts (dedup, inline ≤3, links)
  components/
    AppShell.tsx         "use client" <Page> wrapper; children stay Server Components
    ThemeSync.tsx        "use client" THEME_BOOTSTRAP script + media-query listeners
    dashboard/
      DashboardClient.tsx   Orchestrator
      ControlBar.tsx        Branch/job/window/view/metric selects + filters + refresh
      LoadProgress.tsx      Progress + cancel
      SummaryStrip.tsx      Run count summary
      HeatmapMatrix.tsx     Suite × run CSS Grid
      HeatmapGrid.tsx       Compact per-suite grid
      HeatmapTable.tsx      Sortable suite table with two-tier QE-agent badges
      HeatmapCell.tsx       Shared cell primitive
      HeatmapLegend.tsx     Bucket legend
      CrpTimingsView.tsx    Console-only trend and repeated-load charts, attempt selector
      SuiteDetailPanel.tsx  Drawer: stats, runs, top failures, OCPBUGS tab, QE agent tab
      BugPromptPanel.tsx    ClipboardCopy of generated markdown
      heatmap.module.css    Grid layout + PF semantic token colors
  hooks/
    useCatalog.ts
    useRunAnalysis.ts    Client fan-out, progress, abort, force-refresh
    useCrpTimings.ts     Timing-only fan-out, abort, force-refresh; no junit scan
  testing/
    render.ts            Minimal render/renderHook harness (react-dom + act) + DOM query helpers; component and hook tests opt into jsdom via a per-file `// @vitest-environment jsdom` docblock
    fixtures.ts          Typed domain fixture factories (build, suiteResult, suiteStat, analysis, …)
    setup.ts             Global vitest setup — ResizeObserver/IntersectionObserver stubs jsdom lacks
```

## Critical design decisions

### junit discovery — JUNIT_RE, no path assumptions

The filter is the one prow's own spyglass junit lens uses, which is broader than ci-search's:

```ts
export const JUNIT_RE = /.*junit.*\.xml$/;
```

Discovery = full recursive GCS listing of the build prefix, filtered by this regex. No per-job candidate paths, no directory shortcuts — a job rename or new artifact layout changes nothing.

`playwright-standard-junit.xml` **does** match, alongside `junit-playwright.xml`. The two describe the same suites, but the standard file has already collapsed retries and so reports zero flakes. `resolveSuitesAcrossFiles` in [analyze.ts](src/lib/ci/analyze.ts) keeps, per suite name, the copy whose cases recorded the most attempts — the retry-preserving one. Relying on the sorted filename order instead would make the flake rate depend on a filename.

Within a single file, `mergeSuitesByName` in [junit.ts](src/lib/ci/junit.ts) unions `<testsuite>` elements that share a name. jest emits one element per test file, so two files with the same top-level `describe()` text collide (14 such collisions in the frontend job); every consumer indexes suites by name, so an unmerged duplicate is invisible.

Cost per cold build: ~4.5 s, 10,000 objects, 11 GCS pages. Cached immutably after first fetch.

### QE-agent fix artifacts (console only)

The Console QE agent runs inside e2e prow jobs and writes artifacts under `{runPrefix}artifacts/{test-step}/openshift-console-qe-agent/artifacts/`. Discovery reuses the same recursive listing the junit scan already performs (`listRunObjects` in [artifacts.ts](src/lib/ci/artifacts.ts)) — matching on the `openshift-console-qe-agent/artifacts/` marker anywhere in the path, so the test-step name (`e2e-gcp-console`, `e2e-cypress`, …) is irrelevant. Runs without the marker cost zero extra requests, which also scopes the feature to `openshift/console` without an explicit repo gate.

Manifest (`console-flake-result.json`) is the source of truth: `classification[]` (analyzed failures, with `spec` equal to the junit suite name — direct string join), `targets[]` (specs the patch fixes), `verification_status`, `reason`, `tested_commit`. The patch and analysis markdown are downloaded eagerly when the listing shows them (~10 KB total) and cached in `RunResult.qeAgent`. QE-agent fetch failures are **non-fatal** (`qeAgentError`) — they never mark a run errored.

Join semantics ([aggregate.ts](src/lib/ci/aggregate.ts)): `SuiteStat.qeAgent.analyzedIn` = runs where the suite appears in `classification[]`; `patchRuns` = runs where the patch targets the suite **and** the patch file exists (unverified counts). Two-tier badge in the table view: green "Fix proposed" (patch targets it, tooltip shows verification) over blue "QE-analyzed" (analyzed without a fix for it). The "QE-agent fixes only" switch (console + table view only) filters to `patchRuns > 0`. The drawer's "QE agent" tab lists every run that analyzed the suite — inline patch diff, verification label, classification, and links to analysis.md / patch / evidence on GCS (`gcsObjectUrl`).

Prompts ([qePrompt.ts](src/lib/jira/qePrompt.ts)): suites with patches get an artifact section in both the single and bulk triage prompts — patch runs deduplicated by content, newest first, first 3 distinct patches inlined as diffs, the rest as GCS links. A dedicated step instructs the agent to **ask the user** whether to aggregate the artifacts, suggest a fix, and open a PR (always a new PR against `main`, referencing the OCPBUGS bug and failing runs, stating the verification status). Step numbering shifts by one when patches are present.

The `runresult` cache key is `v3` — v1 entries predate `qeAgent` and v2 entries carry shadowed duplicate suites, so both are ignored, forcing a one-time re-download of cached runs.

### Filter-bar switches and the bulk prompt

The three ControlBar switches — "Low-sample & healthy suites", "CI step results", "QE-agent fixes only" — are the single vocabulary of suite visibility. The rules live in [suiteFilters.ts](src/lib/ci/suiteFilters.ts) (`isLowSampleSuite`: `appearedIn < 3 || distinctPRs < 2`; `isCiStepSuite`: `origin === "ci-operator"`; `hasQeAgentFix`: `patchRuns > 0`) and are used by every heatmap view, never inlined. The same switches gate the bulk triage prompt: `actionableSuites` ([bulkPrompt.ts](src/lib/jira/bulkPrompt.ts)) applies them on top of the ≥ 10% unhealthy threshold, `/api/bulk-prompt` accepts them as `showLowSample`/`showCiSteps`/`qeFixesOnly` query params with the dashboard defaults (both hidden, no QE restriction), and the BulkTriageModal carries the live switch state into both its inline prompt and the API URL it displays — so a copied URL always reproduces the table the user sees.

### Retry dedup

Playwright re-runs failed testcases and emits duplicate `<testcase>` entries in the same file. Group by `(suiteName, name, classname)` in document order. Last attempt wins for `outcome`. A group is `flaked` when `attempts > 1 && outcome === "pass" && any earlier attempt failed`.

Cross-validation: deduping `junit-playwright.xml` must reproduce the case count and failure count in `playwright-standard-junit.xml` exactly.

### Metrics and denominators

Default metric: `unhealthyRate = (failedIn + flakedIn) / appearedIn`. Hard-failure-only would be nearly all-green on builds prow marks FAILURE due to flakes alone (verified empirically — build `2097545731324776448` has 1 hard failure and 8 flakes yet prow Result=FAILURE).

`appearedIn` = analyzed runs where the suite `ran` (≥1 non-skipped case). All-skipped suite appearances are excluded from the denominator. PENDING/ABORTED/ERROR runs are excluded entirely.

### Build IDs

Prow build IDs (e.g. `2097707370711879680`) exceed `Number.MAX_SAFE_INTEGER`. Always keep as strings. Use `BigInt` only for pagination comparisons. Never pass to `parseInt` or `Number`.

### Version mapping for JIRA bugs

`/api/dev-version` finds the in-development version: the lowest-numbered release branch whose HEAD SHA matches `main` on GitHub. Currently: `release-5.1` → version `5.1`.

Bug version selection:

- `main` → `5.1.0` (dev version + `.0`)
- `release-X.Y >= devVersion` → `X.Y.0`
- `release-X.Y < devVersion` → **`X.Y.z`** (z-stream; it is a maintenance branch)

Both `versions` (Affects) and `customfield_10855` (Target Version) receive the same computed string.

Compare versions as int tuples — `release-3.11` must sort below `release-4.1`.

### Cache

`LayeredCache` pinned to `globalThis` survives Turbopack HMR. Memory LRU tier always on. Filesystem tier (`$CI_CACHE_DIR ?? os.tmpdir()/…`) self-disables on `EROFS`/`EACCES` — safe on Vercel's read-only root. Terminal build results (`prowResult ∈ {SUCCESS, FAILURE}`) are immutable and cached forever. PENDING results are never cached.

### All upstream fetching is server-side

Prow HTML and GCS object downloads send no CORS headers. Everything goes through `/api/*` route handlers. No `proxy.ts`, no generic pass-through proxy (SSRF risk). Validate `job` against the catalog before interpolating into a prow URL; validate `buildId` against `/^\d{15,25}$/`.

## Environment variables

| Name                    | Default                                       | Purpose                                                                                        |
| ----------------------- | --------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `CI_CACHE_DIR`          | `os.tmpdir()/console-dashboard-squared-cache` | Filesystem cache root                                                                          |
| `CI_MAX_CONCURRENCY`    | `6`                                           | Parallel GCS fetches inside `/api/analyze`                                                     |
| `CI_ANALYZE_BATCH`      | `8`                                           | Max build IDs per `/api/analyze` POST                                                          |
| `CI_CLIENT_CONCURRENCY` | `4`                                           | Parallel `/api/analyze` calls from the browser                                                 |
| `GITHUB_TOKEN`          | —                                             | Raises GitHub unauthenticated 60 req/hr limit                                                  |
| `GOOGLE_ACCESS_TOKEN`   | —                                             | Google OAuth2 bearer token for GCS. Falls back to `gcloud auth print-access-token` when unset. |

### Optional GCS authentication

`test-platform-results-public` is normally readable anonymously, so no credentials are needed.
[googleAuth.ts](src/lib/ci/googleAuth.ts) attaches a bearer token when one happens to be
available and otherwise sends the request unauthenticated.

If GCS starts answering `401`/`403`, supply a credential with
`roles/storage.objectViewer` on the bucket — a service account via `GOOGLE_ACCESS_TOKEN`, or a
local `gcloud` login. A Google **API key will not work**: it identifies a project for quota but
leaves the caller anonymous to IAM. Note that a token authenticates the caller without
authorizing it, so an account lacking a binding still gets `403`.

`prow.ci.openshift.org` has its own access controls, independent of anything above; a Google
credential has no bearing on it. When it answers `403` with a login page, the job-history
scrape in [prow.ts](src/lib/ci/prow.ts) cannot run.

## Running

```sh
pnpm dev          # dev server on :3000
pnpm build        # production build
pnpm lint         # oxlint
pnpm format       # oxfmt (writes in place)
pnpm test         # vitest (offline, uses fixtures)
pnpm test:coverage # vitest + v8 coverage; fails below the 100% thresholds in vitest.config.ts
NET=1 pnpm test   # + network-gated integration tests
```

## OCPBUGS JIRA reference (redhat.atlassian.net)

- cloudId `2b9e35e3-6bd3-4cec-b838-f4249ee02432`
- Project `OCPBUGS` id `10325`, issue type Bug id `10016`
- Required create fields: `project`, `issuetype`, `reporter`, `summary`, `versions`
- Target Version: `customfield_10855` (array of `{"name": "…"}`)
- Release Blocker: `customfield_10847`
- Component "Management Console": id `14749`
- Set versions by name, not id (e.g. `{"name": "5.1.0"}`, `{"name": "5.0.z"}`)
