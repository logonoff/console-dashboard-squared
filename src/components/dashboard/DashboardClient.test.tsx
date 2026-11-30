// @vitest-environment jsdom
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type {
  BranchEntry,
  Build,
  DevVersionResult,
  JobRef,
  RunResult,
  SuiteResult,
} from "@/lib/ci/types";
import {
  build as makeBuild,
  caseResult,
  crpTimingResult,
  qeArtifacts,
  runResult,
  suiteResult,
} from "@/testing/fixtures";
import {
  byLabel,
  click,
  flushAsync,
  query,
  queryAll,
  render,
  text,
  unmountAll,
} from "@/testing/render";
import { DashboardClient } from "./DashboardClient";
import { defined } from "@/testing/defined";

// The timings view is code-split; ECharts cannot lay out under jsdom.
vi.mock(import("@patternfly/react-charts/echarts"), () => ({
  Charts: () => <div className="chart-stub" />,
}));

// The availability probe only ever resolves against a stubbed fetch; the
// override lets one test make it reject.
const probe = vi.hoisted(() => ({
  reject: null as string | null,
}));

vi.mock(import("@/lib/ci/crpTimingAvailability"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    checkCrpTimingAvailability: (
      ...args: Parameters<typeof actual.checkCrpTimingAvailability>
    ) =>
      probe.reject === null
        ? actual.checkCrpTimingAvailability(...args)
        : Promise.reject(new Error(probe.reject)),
  };
});

const MAIN_JOB = "pull-ci-openshift-console-main-e2e-gcp-console";
const CYPRESS_JOB = "pull-ci-openshift-console-main-e2e-cypress";
const RELEASE_JOB = "pull-ci-openshift-console-release-5.1-e2e-gcp-console";

const FLAKY_SUITE = "console/crud/other-routes.spec.ts";
const QE_SUITE = "console/dashboards/overview.spec.ts";

const job = (name: string, suffix: string, branch: string): JobRef => ({
  name,
  suffix,
  branch,
  lastRunIso: "2026-11-24T10:00:00Z",
});

const BRANCHES: BranchEntry[] = [
  {
    id: "main",
    jobs: [
      job(MAIN_JOB, "e2e-gcp-console", "main"),
      job(CYPRESS_JOB, "e2e-cypress", "main"),
    ],
  },
  {
    id: "release-5.1",
    jobs: [job(RELEASE_JOB, "e2e-gcp-console", "release-5.1")],
  },
];

const DEV_VERSION: DevVersionResult = {
  version: "5.1",
  jiraVersion: "5.1.0",
  sourceBranch: "release-5.1",
  resolvedVia: "sha",
};

function buildsFor(jobName: string, idBase: number, prBase: number): Build[] {
  return [0, 1, 2].map((i) =>
    makeBuild({
      id: `20975457313247${idBase + i}`,
      jobName,
      prNumber: prBase + i,
      startedIso: `2026-11-2${i}T10:00:00.000Z`,
      startedMs: Date.parse(`2026-11-2${i}T10:00:00.000Z`),
    }),
  );
}

const BUILDS: Record<string, Build[]> = {
  [MAIN_JOB]: buildsFor(MAIN_JOB, 76_100, 101),
  [CYPRESS_JOB]: buildsFor(CYPRESS_JOB, 76_200, 201),
  [RELEASE_JOB]: buildsFor(RELEASE_JOB, 76_300, 301),
};

const failingSuite = (name: string): SuiteResult =>
  suiteResult({
    name,
    cases: [
      caseResult({
        outcome: "fail",
        failureType: "Error",
        failureMessage: "expected the masthead",
      }),
    ],
  });

const qeAgent = qeArtifacts({
  classification: [
    {
      classification: "test_defect",
      name: "renders the masthead",
      observedFlaky: false,
      project: "console",
      spec: QE_SUITE,
    },
  ],
  targets: [
    { name: "renders the masthead", project: "console", spec: QE_SUITE },
  ],
  patchPath: "qe/fix.patch",
  patchContent: "diff --git a/x b/x",
  verificationStatus: "unverified",
});

const defaultRun = (buildId: string): RunResult =>
  runResult({
    buildId,
    suites: [failingSuite(FLAKY_SUITE), failingSuite(QE_SUITE)],
    qeAgent,
  });

interface Server {
  branches: () => Response;
  jobs: (branch: string) => Response;
  devVersion: () => Response | Promise<Response>;
  runs: (jobName: string) => Response | Promise<Response>;
  analyze: (ids: string[]) => Response | Promise<Response>;
  timings: (ids: string[]) => Response | Promise<Response>;
  runFor: (buildId: string) => RunResult;
}

let server: Server;

function freshServer(): Server {
  return {
    branches: () => Response.json({ branches: BRANCHES }),
    jobs: (branch) =>
      Response.json({
        jobs: BRANCHES.find((entry) => entry.id === branch)?.jobs ?? [],
      }),
    devVersion: () => Response.json(DEV_VERSION),
    runs: (jobName) => Response.json({ builds: BUILDS[jobName] ?? [] }),
    analyze: (ids) =>
      Response.json({ results: ids.map((id) => server.runFor(id)) }),
    // No recorded timings by default, so the CRP view stays unavailable.
    timings: (ids) =>
      Response.json({
        results: ids.map((id) =>
          crpTimingResult({ buildId: id, attempts: [] }),
        ),
      }),
    runFor: defaultRun,
  };
}

function postedIds(init: RequestInit | undefined): string[] {
  const raw = typeof init?.body === "string" ? init.body : "{}";
  const body = JSON.parse(raw) as { builds?: { id: string }[] };
  return (body.builds ?? []).map((entry) => entry.id);
}

const fetchMock = vi.fn<typeof fetch>();

/** Make every analyzed build report a recorded timing attempt. */
function enableTimings(): void {
  server.timings = (ids) =>
    Response.json({
      results: ids.map((id) => crpTimingResult({ buildId: id })),
    });
}

/** A promise plus the function that settles it, for deferring a response. */
function gated(): [Promise<void>, () => void] {
  let open: (() => void) | null = null;
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  return [gate, () => open?.()];
}

function requestPath(input: RequestInfo | URL): string {
  if (typeof input === "string") {
    return input;
  }
  return input instanceof URL ? input.href : input.url;
}

function requestUrls(): string[] {
  return fetchMock.mock.calls.map(([input]) => requestPath(input));
}

// The timings view is code-split; loading its ECharts module graph on demand
// takes far longer than the act() flushes below, so it is warmed up once.
beforeAll(async () => {
  await import("./CrpTimingsView");
});

beforeEach(() => {
  probe.reject = null;
  server = freshServer();
  fetchMock.mockReset();
  fetchMock.mockImplementation((input, init) => {
    const raw = requestPath(input);
    const url = new URL(raw, "http://localhost");
    switch (url.pathname) {
      case "/api/branches": {
        return Promise.resolve(server.branches());
      }
      case "/api/jobs": {
        return Promise.resolve(
          server.jobs(url.searchParams.get("branch") ?? ""),
        );
      }
      case "/api/dev-version": {
        return Promise.resolve(server.devVersion());
      }
      case "/api/runs": {
        return Promise.resolve(server.runs(url.searchParams.get("job") ?? ""));
      }
      case "/api/analyze": {
        return Promise.resolve(server.analyze(postedIds(init)));
      }
      case "/api/crp-timings": {
        return Promise.resolve(server.timings(postedIds(init)));
      }
      default: {
        return Promise.reject(new Error(`unexpected request ${raw}`));
      }
    }
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  unmountAll();
});

/**
 * Drain the promise chains behind the catalog, runs, analyze and the
 * code-split timings view. A macrotask per round lets dynamic imports resolve.
 */
async function settle(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await flushAsync(
      () =>
        new Promise<void>((resolve) => {
          setTimeout(resolve, 0);
        }),
    );
  }
}

function toggles(): HTMLElement[] {
  return queryAll("button.pf-v6-c-menu-toggle");
}

function chooseOption(label: string): void {
  const item = queryAll("button.pf-v6-c-menu__item").find(
    (element) =>
      element.querySelector(".pf-v6-c-menu__item-text")?.textContent.trim() ===
      label,
  );
  if (!item) {
    throw new Error(`No menu option labelled ${JSON.stringify(label)}`);
  }
  click(item);
}

async function pick(toggleIndex: number, label: string): Promise<void> {
  click(toggles()[toggleIndex]);
  chooseOption(label);
  await settle();
}

function buttonByText(label: string): HTMLElement {
  const match = queryAll("button").find((element) => text(element) === label);
  if (!match) {
    throw new Error(`No button labelled ${JSON.stringify(label)}`);
  }
  return match;
}

function rowNames(): string[] {
  return queryAll("tbody tr").map((row) =>
    text(row.querySelector("button.pf-v6-c-button") ?? row),
  );
}

function rowFor(label: string): HTMLElement {
  const index = rowNames().indexOf(label);
  if (index === -1) {
    throw new Error(`No suite row for ${JSON.stringify(label)}`);
  }
  return queryAll("tbody tr")[index];
}

function drawerPanel(): HTMLElement | undefined {
  return queryAll(".pf-v6-c-drawer__panel h3").at(0);
}

function drawerTitle(): string {
  const heading = drawerPanel();
  return heading === undefined ? "" : text(heading);
}

function drawerText(): string {
  return text(query(".pf-v6-c-drawer__panel"));
}

async function mount() {
  const result = render(<DashboardClient />);
  await settle();
  return result;
}

/** Mount, pick the main branch and the console job, and wait for the analysis. */
async function mountAnalyzed() {
  const result = await mount();
  await pick(1, "main");
  await pick(2, "e2e-gcp-console");
  return result;
}

describe("catalog loading and failures", () => {
  it("shows a spinner until the branch catalog resolves", async () => {
    render(<DashboardClient />);
    expect(byLabel("Loading branch catalog…")).toBeDefined();
    await settle();
    expect(queryAll("[aria-label='Loading branch catalog…']")).toHaveLength(0);
    expect(text(toggles()[0])).toBe("OpenShift Console");
  });

  it("surfaces a failing branch catalog instead of an empty picker", async () => {
    server.branches = () =>
      Response.json({ error: "GCS 403: anonymous caller" }, { status: 403 });
    const { container } = await mount();
    expect(text(query(".pf-v6-c-alert", container))).toContain(
      "GCS 403: anonymous caller",
    );
    click(toggles()[1]);
    expect(
      queryAll(".pf-v6-c-menu__item-text").map((element) => text(element)),
    ).toStrictEqual(["All branches"]);
  });

  it("surfaces a failing job listing", async () => {
    server.jobs = () =>
      Response.json({ error: "jobs unavailable" }, { status: 500 });
    const { container } = await mount();
    await pick(1, "main");
    expect(text(query(".pf-v6-c-alert", container))).toContain(
      "jobs unavailable",
    );
  });

  it("ignores a failing dev-version lookup", async () => {
    server.devVersion = () => Promise.reject(new Error("offline"));
    await mountAnalyzed();
    expect(rowNames().toSorted()).toStrictEqual([
      "other-routes.spec.ts",
      "overview.spec.ts",
    ]);
  });

  it("invites the user to choose a branch and job before anything is selected", async () => {
    const { container } = await mount();
    expect(text(container)).toContain(
      "Select a branch and job above to start.",
    );
  });
});

describe("analysis loading", () => {
  it("analyzes the selected job and renders its suites", async () => {
    const { container } = await mountAnalyzed();
    expect(requestUrls()).toContain(
      `/api/runs?job=${encodeURIComponent(MAIN_JOB)}&days=14&repo=openshift%2Fconsole`,
    );
    expect(text(container)).toContain("3 analyzed");
    expect(rowNames().toSorted()).toStrictEqual([
      "other-routes.spec.ts",
      "overview.spec.ts",
    ]);
  });

  it("re-fetches with the chosen window length", async () => {
    await mountAnalyzed();
    await pick(3, "7 days");
    expect(requestUrls()).toContain(
      `/api/runs?job=${encodeURIComponent(MAIN_JOB)}&days=7&repo=openshift%2Fconsole`,
    );
  });

  it("re-fetches without the force flag on Refresh", async () => {
    await mountAnalyzed();
    fetchMock.mockClear();
    click(buttonByText("Refresh"));
    await settle();
    expect(requestUrls().some((url) => url.includes("force=1"))).toBe(false);
    expect(requestUrls().some((url) => url.startsWith("/api/runs"))).toBe(true);
  });

  it("re-downloads artifacts on a force refresh", async () => {
    await mountAnalyzed();
    fetchMock.mockClear();
    click(byLabel("Re-download artifacts"));
    await settle();
    expect(requestUrls().some((url) => url.includes("force=1"))).toBe(true);
  });

  it("shows progress and lets the user cancel an in-flight analysis", async () => {
    // A holder object: control-flow analysis would narrow a plain `let` to
    // its initialiser, since the assignment happens inside a callback.
    const pending: { release?: () => void } = {};
    server.analyze = (ids) =>
      new Promise<Response>((resolve) => {
        pending.release = () => {
          resolve(Response.json({ results: ids.map((id) => defaultRun(id)) }));
        };
      });
    const { container } = await mountAnalyzed();
    expect(text(container)).toContain("Analyzing 0 / 3 builds…");
    click(buttonByText("Cancel"));
    await settle();
    expect(text(container)).not.toContain("Analyzing");
    pending.release?.();
    await settle();
    expect(queryAll("tbody tr")).toHaveLength(0);
  });

  it("reports a failing runs listing and retries on demand", async () => {
    server.runs = () => Response.json({ error: "prow 403" }, { status: 403 });
    const { container } = await mountAnalyzed();
    expect(text(query(".pf-v6-c-alert", container))).toContain("prow 403");

    server.runs = (jobName) => Response.json({ builds: BUILDS[jobName] ?? [] });
    click(buttonByText("Retry"));
    await settle();
    expect(queryAll(".pf-v6-c-alert")).toHaveLength(0);
    expect(rowNames()).toHaveLength(2);
  });

  it("names the status code when the runs route sends no message", async () => {
    server.runs = () => Response.json({}, { status: 500 });
    const { container } = await mountAnalyzed();
    expect(text(query(".pf-v6-c-alert", container))).toContain(
      "Runs: HTTP 500",
    );
  });

  it("stringifies a rejection that is not an Error", async () => {
    const nonError: unknown = "prow exploded";
    server.runs = () => {
      throw nonError;
    };
    const { container } = await mountAnalyzed();
    expect(text(query(".pf-v6-c-alert", container))).toContain("prow exploded");
  });

  it("does nothing when Refresh is pressed before a job is chosen", async () => {
    await mount();
    fetchMock.mockClear();
    click(buttonByText("Refresh"));
    await settle(2);
    expect(requestUrls().some((url) => url.startsWith("/api/runs"))).toBe(
      false,
    );
  });

  it("discards the builds of a load that a newer load superseded", async () => {
    const [gate, release] = gated();
    server.runs = async (jobName) => {
      await gate;
      return Response.json({ builds: BUILDS[jobName] ?? [] });
    };

    await mountAnalyzed();
    // Refresh is disabled mid-load, so the window change is what supersedes it.
    await pick(3, "7 days");
    release();
    await settle();

    // Both loads saw the same builds; only the newest one analyzed them.
    expect(requestUrls().filter((url) => url === "/api/analyze")).toHaveLength(
      1,
    );
    expect(rowNames()).toHaveLength(2);
  });

  it("reports only the current load's failure when an older one also fails", async () => {
    const [gate, release] = gated();
    server.runs = async () => {
      await gate;
      return Response.json({ error: "prow timed out" }, { status: 504 });
    };

    await mountAnalyzed();
    await pick(3, "7 days");
    release();
    await settle();

    const alerts = queryAll(".pf-v6-c-alert");
    expect(alerts).toHaveLength(1);
    expect(text(alerts[0])).toContain("prow timed out");
  });
});

// Both the suite table and the matrix render a <table>, so each view is
// identified by its own accessible name rather than by tag.
const suiteTable = () =>
  queryAll('table[aria-label="Test suite failure table"]');
const matrix = () => queryAll('table[aria-label="Test suite failure matrix"]');

describe("heatmap views", () => {
  it("switches between the table, matrix and grid views", async () => {
    const { container } = await mountAnalyzed();
    expect(suiteTable()).toHaveLength(1);
    expect(matrix()).toHaveLength(0);

    click(query("#view-matrix"));
    expect(suiteTable()).toHaveLength(0);
    expect(matrix()).toHaveLength(1);
    expect(text(container)).toContain("Not in junit");

    click(query("#view-grid"));
    expect(suiteTable()).toHaveLength(0);
    expect(matrix()).toHaveLength(0);
    expect(text(container)).toContain("Not in junit");

    click(query("#view-table"));
    expect(suiteTable()).toHaveLength(1);
    expect(text(container)).not.toContain("Not in junit");
  });

  it("restricts the table to QE-agent fixes when the switch is on", async () => {
    await mountAnalyzed();
    click(byLabel("Filter suites with QE-agent fixes"));
    expect(rowNames()).toStrictEqual(["overview.spec.ts"]);
  });
});

describe("export and bulk triage", () => {
  it("downloads the suite table as CSV", async () => {
    const createObjectURL = vi.fn<() => string>(() => "blob:csv");
    const revokeObjectURL = vi.fn<(url: string) => void>();
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      value: createObjectURL,
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      value: revokeObjectURL,
    });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    await mountAnalyzed();
    click(buttonByText("Export CSV"));
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:csv");
  });

  it("opens the bulk triage modal over the current analysis", async () => {
    await mountAnalyzed();
    expect(queryAll(".pf-v6-c-modal-box")).toHaveLength(0);
    click(buttonByText("Bulk triage prompt"));
    const modal = query(".pf-v6-c-modal-box");
    expect(text(modal)).toContain("Bulk OCPBUGS triage prompt");
    expect(text(modal)).toContain("unhealthy rate ≥ 10%");
    click(buttonByText("Close"));
    // The modal lingers for its close animation before unmounting.
    await flushAsync(
      () =>
        new Promise<void>((resolve) => {
          setTimeout(resolve, 350);
        }),
    );
    expect(queryAll(".pf-v6-c-modal-box")).toHaveLength(0);
  });
});

describe("aggregate branch mode", () => {
  it("analyzes every branch's copy of the chosen job suffix", async () => {
    await mount();
    await pick(1, "All branches");
    click(toggles()[2]);
    expect(
      queryAll(".pf-v6-c-menu__item-text").map((element) => text(element)),
    ).toStrictEqual(["e2e-gcp-console"]);
    chooseOption("e2e-gcp-console");
    await settle();

    const urls = requestUrls();
    expect(urls.some((url) => url.includes(encodeURIComponent(MAIN_JOB)))).toBe(
      true,
    );
    expect(
      urls.some((url) => url.includes(encodeURIComponent(RELEASE_JOB))),
    ).toBe(true);
    expect(text(query("table"))).toContain("main, 5.1");
  });

  it("forces a re-download for every branch's job", async () => {
    await mount();
    await pick(1, "All branches");
    await pick(2, "e2e-gcp-console");
    fetchMock.mockClear();
    click(byLabel("Re-download artifacts"));
    await settle();
    const forced = requestUrls().filter(
      (url) => url.startsWith("/api/runs") && url.includes("force=1"),
    );
    expect(forced).toHaveLength(2);
  });

  it("offers no aggregate jobs before the catalog arrives", async () => {
    server.branches = () => Response.json({ branches: [] });
    await mount();
    await pick(1, "All branches");
    click(toggles()[2]);
    expect(queryAll(".pf-v6-c-menu__item-text")).toHaveLength(0);
  });
});

describe("CRP timings view", () => {
  it("ignores a timing probe that a newer load superseded", async () => {
    const [gate, release] = gated();
    server.timings = async (ids) => {
      await gate;
      return Response.json({
        results: ids.map((id) => crpTimingResult({ buildId: id })),
      });
    };
    await mountAnalyzed();
    click(buttonByText("Refresh"));
    release();
    await settle();
    expect(queryAll("#view-timings")).toHaveLength(1);
  });

  it("keeps the dashboard usable when the availability probe fails", async () => {
    probe.reject = "probe exploded";
    const { container } = await mountAnalyzed();
    expect(queryAll(".pf-v6-c-alert")).toHaveLength(0);
    expect(queryAll("#view-timings")).toHaveLength(0);
    expect(text(container)).toContain("3 analyzed");
  });

  it("offers the timings view only once a timing artifact is found", async () => {
    await mountAnalyzed();
    expect(queryAll("#view-timings")).toHaveLength(0);

    enableTimings();
    click(buttonByText("Refresh"));
    await settle();
    expect(queryAll("#view-timings")).toHaveLength(1);
  });

  it("renders the timing charts after switching to the view", async () => {
    enableTimings();
    const { container } = await mountAnalyzed();
    click(query("#view-timings"));
    await settle();
    expect(text(container)).toContain("CRP-blame timings");
    expect(text(container)).toContain("Mean duration across runs");
  });

  it("falls back to the table when the timings turn out to be empty", async () => {
    enableTimings();
    await mountAnalyzed();
    server.timings = (ids) =>
      Response.json({
        results: ids.map((id) =>
          crpTimingResult({ buildId: id, attempts: [] }),
        ),
      });
    click(query("#view-timings"));
    await settle();
    expect(query("#view-table").getAttribute("aria-pressed")).toBe("true");
  });

  it("returns to the table view when the job changes while timings are shown", async () => {
    enableTimings();
    await mountAnalyzed();
    click(query("#view-timings"));
    await settle();
    expect(query("#view-timings").getAttribute("aria-pressed")).toBe("true");

    await pick(2, "e2e-cypress");
    expect(query("#view-table").getAttribute("aria-pressed")).toBe("true");
  });

  it("cancels an in-flight timing load from the progress bar", async () => {
    enableTimings();
    await mountAnalyzed();
    const [gate, release] = gated();
    server.timings = async () => {
      await gate;
      return Response.json({ results: [] });
    };
    click(query("#view-timings"));
    await settle(2);
    click(buttonByText("Cancel"));
    await settle();
    expect(queryAll(".pf-v6-c-progress")).toHaveLength(0);
    release();
    await settle();
  });
});

describe("suite drawer", () => {
  it("opens on a row click and closes when the same row is clicked again", async () => {
    await mountAnalyzed();
    click(rowFor("other-routes.spec.ts"));
    expect(drawerTitle()).toBe("other-routes.spec.ts");

    click(rowFor("other-routes.spec.ts"));
    expect(drawerPanel()).toBeUndefined();
  });

  it("closes from the drawer's own close button", async () => {
    await mountAnalyzed();
    click(rowFor("other-routes.spec.ts"));
    click(byLabel("Close drawer panel"));
    expect(drawerPanel()).toBeUndefined();
  });

  it("shows the refreshed numbers for the suite it is open on", async () => {
    await mountAnalyzed();
    click(rowFor("other-routes.spec.ts"));
    expect(drawerText()).toContain("Unhealthy rate100% (3/3)");

    // Only the newest run keeps failing; the drawer must follow the new stat.
    server.runFor = (buildId) =>
      runResult({
        buildId,
        suites: [
          buildId.endsWith("76100")
            ? failingSuite(FLAKY_SUITE)
            : suiteResult({ name: FLAKY_SUITE }),
          failingSuite(QE_SUITE),
        ],
        qeAgent,
      });
    click(buttonByText("Refresh"));
    await settle();

    expect(drawerTitle()).toBe("other-routes.spec.ts");
    expect(drawerText()).toContain("Unhealthy rate33% (1/3)");
    expect(drawerText()).not.toContain("100% (3/3)");
  });

  it("closes when the refreshed analysis no longer has the selected suite", async () => {
    await mountAnalyzed();
    click(rowFor("other-routes.spec.ts"));
    expect(drawerPanel()).toBeDefined();

    server.runFor = (buildId) =>
      runResult({ buildId, suites: [failingSuite(QE_SUITE)], qeAgent });
    click(buttonByText("Refresh"));
    await settle();

    expect(drawerPanel()).toBeUndefined();
    expect(rowNames()).toStrictEqual(["overview.spec.ts"]);
  });

  it("resets the drawer tabs when moving to a suite without QE data", async () => {
    await mountAnalyzed();
    click(rowFor("overview.spec.ts"));
    const qeTab = queryAll("button.pf-v6-c-tabs__link").find(
      (element) => text(element) === "QE agent",
    );
    click(defined(qeTab, "QE agent tab"));
    expect(text(query("section[role='tabpanel']:not([hidden])"))).toContain(
      "The QE agent analyzed this suite",
    );

    click(rowFor("other-routes.spec.ts"));
    expect(
      queryAll("button.pf-v6-c-tabs__link").map((element) => text(element)),
    ).toStrictEqual(["Failing runs", "Top failures", "OCPBUGS"]);
    expect(text(query("section[role='tabpanel']:not([hidden])"))).not.toBe("");
  });
});

describe("repository switching", () => {
  it("drops the previous repository's analysis", async () => {
    const { container } = await mountAnalyzed();
    expect(rowNames()).toHaveLength(2);

    await pick(0, "Console Operator");

    expect(queryAll("tbody tr")).toHaveLength(0);
    expect(buttonByText("Export CSV").hasAttribute("disabled")).toBe(true);
    expect(buttonByText("Bulk triage prompt").hasAttribute("disabled")).toBe(
      true,
    );
    expect(text(container)).toContain(
      "Select a branch and job above to start.",
    );
    expect(text(toggles()[0])).toBe("Console Operator");
    expect(text(toggles()[1])).toBe("Select branch");
  });

  it("leaves the timings view for a repository that has none", async () => {
    server.timings = (ids) =>
      Response.json({
        results: ids.map((id) => crpTimingResult({ buildId: id })),
      });
    await mountAnalyzed();
    click(query("#view-timings"));
    await settle();

    await pick(0, "Console Operator");
    expect(query("#view-table").getAttribute("aria-pressed")).toBe("true");
    expect(
      queryAll("[aria-label='Filter suites with QE-agent fixes']"),
    ).toHaveLength(0);
  });

  it("skips the timing probe for a repository without CRP artifacts", async () => {
    await mount();
    await pick(0, "Console Operator");
    await pick(1, "main");
    await pick(2, "e2e-gcp-console");
    expect(requestUrls()).not.toContain("/api/crp-timings");
    expect(rowNames()).toHaveLength(2);
  });

  it("drops the analysis when the branch changes", async () => {
    await mountAnalyzed();
    await pick(1, "release-5.1");
    expect(queryAll("tbody tr")).toHaveLength(0);
    expect(text(toggles()[2])).toBe("Select job");
  });
});
