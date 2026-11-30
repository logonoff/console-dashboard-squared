// @vitest-environment jsdom
import {
  Drawer,
  DrawerContent,
  DrawerContentBody,
} from "@patternfly/react-core";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dptoolsUrl, gcsObjectUrl } from "@/lib/ci/links";
import type {
  DevVersionResult,
  QeAgentSuiteInfo,
  QeAgentSuiteRun,
  SuiteStat,
} from "@/lib/ci/types";
import { analysis, build, consoleRepo, suiteStat } from "@/testing/fixtures";
import {
  byLabel,
  click,
  query,
  queryAll,
  render,
  text,
  unmountAll,
} from "@/testing/render";
import { SuiteDetailPanel } from "./SuiteDetailPanel";

afterEach(() => {
  unmountAll();
});

type Props = Parameters<typeof SuiteDetailPanel>[0];

const noop = (): void => {};

/** PatternFly renders a grey Label without a colour modifier class. */
const GREY_LABEL = "pf-v6-c-label pf-m-filled pf-m-compact";

const devVersion: DevVersionResult = {
  version: "5.1",
  jiraVersion: "5.1.0",
  sourceBranch: "release-5.1",
  resolvedVia: "sha",
};

const qeRun = (overrides: Partial<QeAgentSuiteRun> = {}): QeAgentSuiteRun => ({
  buildId: "2097545731324776448",
  startedIso: "2026-11-24T10:00:00.000Z",
  spyglassUrl: "https://prow.ci.openshift.org/view/gs/build",
  prNumber: 17_149,
  classifications: [],
  hasPatch: false,
  verificationStatus: null,
  verifiedRuns: null,
  reason: null,
  testedCommit: null,
  manifestPath: "qe/console-flake-result.json",
  analysisPath: null,
  patchPath: null,
  evidenceDirPath: null,
  patchContent: null,
  ...overrides,
});

const qeInfo = (
  overrides: Partial<QeAgentSuiteInfo> = {},
): QeAgentSuiteInfo => ({
  analyzedIn: 1,
  patchRuns: 0,
  runs: [qeRun()],
  ...overrides,
});

/** The drawer the dashboard mounts the panel into; it stays collapsed without one. */
const inDrawer = (panel: ReactElement): ReactElement => (
  <Drawer isExpanded position="end">
    <DrawerContent panelContent={panel}>
      <DrawerContentBody />
    </DrawerContent>
  </Drawer>
);

/** Explicit props rather than a spread, which the lint config forbids in JSX. */
function suitePanel(props: Props, key?: string): ReactElement {
  return (
    <SuiteDetailPanel
      key={key}
      suite={props.suite}
      analysis={props.analysis}
      devVersion={props.devVersion}
      repo={props.repo}
      onClose={props.onClose}
    />
  );
}

function renderPanel(overrides: Partial<Props> = {}) {
  const onClose = vi.fn<() => void>();
  const props: Props = {
    suite: suiteStat(),
    analysis: analysis(),
    devVersion,
    repo: consoleRepo,
    onClose,
    ...overrides,
  };
  const result = render(inDrawer(suitePanel(props)));
  return { ...result, onClose, props };
}

/** Text of the one tab panel the Tabs component is currently showing. */
function activePanel(): HTMLElement {
  return query("section[role='tabpanel']:not([hidden])");
}

function tabs(): HTMLElement[] {
  return queryAll("button.pf-v6-c-tabs__link");
}

function tabButton(label: string): HTMLElement {
  const match = tabs().find((element) => text(element) === label);
  if (!match) {
    throw new Error(`No tab named ${JSON.stringify(label)}`);
  }
  return match;
}

function tabLabels(): string[] {
  return tabs().map((element) => text(element));
}

function panelText(): string {
  return text(activePanel());
}

/** Render a suite carrying `qeAgent` data and open its QE agent tab. */
function openQeTab(qeAgent: QeAgentSuiteInfo): HTMLElement {
  renderPanel({ suite: suiteStat({ qeAgent }) });
  click(tabButton("QE agent"));
  return activePanel();
}

/** The keyed panel element the dashboard mounts for one suite. */
function forSuite(suite: SuiteStat): ReactElement {
  return suitePanel(
    {
      suite,
      analysis: analysis(),
      devVersion,
      repo: consoleRepo,
      onClose: noop,
    },
    suite.name,
  );
}

function linkByText(label: string, root: ParentNode = document.body): string {
  const match = queryAll<HTMLAnchorElement>("a", root).find(
    (element) => text(element) === label,
  );

  if (!match) {
    throw new Error(`No link labelled ${JSON.stringify(label)}`);
  }
  return match.getAttribute("href") ?? "";
}

describe("suite drawer header", () => {
  it("shows the basename as the title and the full path below it", () => {
    const { container } = renderPanel({
      suite: suiteStat({ name: "console/crud/other-routes.spec.ts" }),
    });
    expect(text(query("h3", container))).toBe("other-routes.spec.ts");
    expect(text(query("code", container))).toBe(
      "console/crud/other-routes.spec.ts",
    );
  });

  it("badges ci-operator step results", () => {
    renderPanel({ suite: suiteStat({ origin: "ci-operator" }) });
    expect(text(query(".pf-v6-c-label"))).toBe("CI operator step");
  });

  it("omits the badge for real test suites", () => {
    renderPanel();
    expect(queryAll(".pf-v6-c-label")).toHaveLength(0);
  });

  it("reports the close button press", () => {
    const { onClose } = renderPanel();
    click(byLabel("Close drawer panel"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("summarises all three rates and the run count", () => {
    const { container } = renderPanel({
      suite: suiteStat({ appearedIn: 10, failedIn: 3, flakedIn: 2 }),
    });
    const descriptions = queryAll("dd", container).map((element) =>
      text(element),
    );
    expect(descriptions).toStrictEqual([
      "50% (5/10)",
      "30% (3/10)",
      "20% (2/10)",
      "10",
    ]);
  });

  it("links to a dptools search scoped to the job and window", () => {
    const { props } = renderPanel();
    expect(linkByText("Search across jobs (dptools)")).toBe(
      dptoolsUrl({
        searchTerm: props.suite.searchTerm,
        jobName: props.analysis.job.name,
        windowDays: props.analysis.windowDays,
      }),
    );
  });
});

describe("failing runs tab", () => {
  it("reports when the window holds no hard failures", () => {
    renderPanel();
    expect(text(activePanel())).toBe("No hard failures in this window.");
  });

  it("links each failing build to spyglass and to its pull request", () => {
    const failing = build({ id: "2097545731324776448", prNumber: 17_149 });
    renderPanel({
      suite: suiteStat({ failingBuildIds: [failing.id] }),
      analysis: analysis({ builds: [failing] }),
    });
    const panel = activePanel();
    expect(text(panel)).toBe("2097545731324776448 2026-11-24 — PR #17149");
    expect(linkByText("2097545731324776448", panel)).toBe(failing.spyglassUrl);
    expect(linkByText("#17149", panel)).toBe(
      "https://github.com/openshift/console/pull/17149",
    );
  });

  it("omits the pull request link for a post-merge build", () => {
    const failing = build({ id: "2097545731324776449", prNumber: null });
    renderPanel({
      suite: suiteStat({ failingBuildIds: [failing.id] }),
      analysis: analysis({ builds: [failing] }),
    });
    expect(text(activePanel())).toBe("2097545731324776449 2026-11-24");
  });

  it("still lists a build id that fell outside the analyzed builds", () => {
    renderPanel({
      suite: suiteStat({ failingBuildIds: ["2097545731324776999"] }),
      analysis: analysis({ builds: [] }),
    });
    const panel = activePanel();
    expect(text(panel)).toBe("2097545731324776999");
    expect(queryAll("a", panel)[0].hasAttribute("href")).toBe(false);
  });
});

describe("top failures tab", () => {
  it("reports when no failure details were recorded", () => {
    renderPanel();
    click(tabButton("Top failures"));
    expect(text(activePanel())).toBe("No failure details recorded.");
  });

  it("lists each failing case with its recorded messages", () => {
    renderPanel({
      suite: suiteStat({
        appearedIn: 10,
        topCases: [
          {
            name: "renders the masthead",
            failedIn: 4,
            messages: [
              { message: "expected true", type: "Error", count: 3 },
              { message: "timed out", type: null, count: 1 },
            ],
          },
        ],
      }),
    });
    click(tabButton("Top failures"));
    const panel = activePanel();
    expect(text(panel)).toContain("renders the masthead — failed in 4/10 runs");
    expect(queryAll("code", panel).map((c) => text(c))).toStrictEqual([
      "expected true",
      "timed out",
    ]);
  });
});

describe("OCPBUGS tab", () => {
  it("renders the triage prompt and the JIRA pre-check link", () => {
    renderPanel();
    click(tabButton("OCPBUGS"));
    const panel = activePanel();
    expect(text(query("h4", panel))).toBe("OCPBUGS — LLM triage prompt");
    expect(
      linkByText("Pre-check: search JIRA for existing bug", panel).startsWith(
        "https://redhat.atlassian.net/issues/?jql=",
      ),
    ).toBe(true);
  });
});

describe("QE agent tab", () => {
  it("is absent for a suite the QE agent never touched", () => {
    renderPanel();
    expect(tabLabels()).toStrictEqual([
      "Failing runs",
      "Top failures",
      "OCPBUGS",
    ]);
  });

  it("summarises the analyzed and patched run counts", () => {
    const body = openQeTab(qeInfo({ analyzedIn: 4, patchRuns: 2 }));
    expect(text(body)).toContain(
      "The QE agent analyzed this suite in 4 run(s) and proposed a fix patch in 2 run(s).",
    );
  });

  it("renders the run header, verification detail and classifications", () => {
    const spec = "console/crud/other-routes.spec.ts";
    const run = qeRun({
      verificationStatus: "verified",
      verifiedRuns: 1,
      reason: "patch applied cleanly",
      testedCommit: "abcdef1234567890",
      classifications: [
        {
          classification: "test_defect",
          name: "flaky selector",
          observedFlaky: true,
          project: "console",
          spec,
        },
        {
          classification: "product_defect",
          name: "server 500",
          observedFlaky: false,
          project: "console",
          spec,
        },
        {
          classification: "infra",
          name: "cluster lost",
          observedFlaky: false,
          project: null,
          spec,
        },
      ],
    });
    const panelBody = openQeTab(qeInfo({ runs: [run] }));
    const body = text(panelBody);
    expect(body).toContain("2097545731324776448 2026-11-24 — PR #17149");
    expect(body).toContain(
      "Verification: verifiedreason: patch applied cleanly — 1 verified run",
    );
    expect(body).toContain("commit abcdef123");
    expect(body).toContain("test_defect flaky selector (observed flaky)");
    expect(body).toContain("product_defect server 500");
    expect(body).toContain("infra cluster lost");
    expect(body).toContain("No fix proposed for this suite in this run.");

    const labels = queryAll(".pf-v6-c-label", panelBody);
    expect(labels.map((label) => text(label))).toStrictEqual([
      "verified",
      "test_defect",
      "product_defect",
      "infra",
    ]);
    expect(labels[0].className).toContain("pf-m-green");
    expect(labels[1].className).toContain("pf-m-blue");
    expect(labels[2].className).toContain("pf-m-orange");
    // grey is the Label default and carries no colour modifier class
    expect(labels[3].className).toBe(GREY_LABEL);
  });

  it("pluralises the verified run count and marks an unverified patch", () => {
    const run = qeRun({
      verificationStatus: "unverified",
      verifiedRuns: 3,
      hasPatch: true,
      patchContent: "--- a/x\n+++ b/x\n",
    });
    const body = openQeTab(qeInfo({ patchRuns: 1, runs: [run] }));
    expect(text(body)).toContain("Verification: unverified3 verified runs");
    expect(query(".pf-v6-c-label", body).className).toContain("pf-m-orange");
    expect(text(query("code", body))).toBe("--- a/x +++ b/x");
  });

  it("falls back to an unknown status with no detail line", () => {
    const body = openQeTab(qeInfo({ runs: [qeRun({ verifiedRuns: 0 })] }));
    expect(text(body)).toContain("Verification: unknown");
    expect(query(".pf-v6-c-label", body).className).toBe(GREY_LABEL);
  });

  it("notes when the patch exists but its content was not downloaded", () => {
    const run = qeRun({ hasPatch: true, patchContent: null });
    const body = openQeTab(qeInfo({ patchRuns: 1, runs: [run] }));
    expect(text(body)).toContain(
      "Patch content unavailable — open the patch file below.",
    );
  });

  it("omits the pull request link for a post-merge QE run", () => {
    const body = openQeTab(qeInfo({ runs: [qeRun({ prNumber: null })] }));
    expect(text(body)).not.toContain("PR #");
  });

  it("links analysis.md, the patch and the evidence directory on GCS", () => {
    const run = qeRun({
      hasPatch: true,
      analysisPath: "qe/analysis.md",
      patchPath: "qe/fix.patch",
      evidenceDirPath: "qe/evidence/",
    });
    const body = openQeTab(qeInfo({ patchRuns: 1, runs: [run] }));
    expect(linkByText("analysis.md", body)).toBe(
      gcsObjectUrl("qe/analysis.md"),
    );
    expect(linkByText("patch", body)).toBe(gcsObjectUrl("qe/fix.patch"));
    expect(linkByText("evidence", body)).toBe(gcsObjectUrl("qe/evidence/"));
  });

  it("renders no artifact links when the run recorded none", () => {
    const body = openQeTab(qeInfo());
    const links = queryAll("a", body).map((anchor) => text(anchor));
    expect(links).toStrictEqual(["2097545731324776448", "#17149"]);
  });
});

describe("tab state across suites", () => {
  const withQe: SuiteStat = suiteStat({
    name: "console/with-qe.spec.ts",
    qeAgent: qeInfo(),
  });
  const withoutQe: SuiteStat = suiteStat({ name: "console/plain.spec.ts" });

  it("returns to the first tab when the drawer switches to a suite without QE data", () => {
    const { rerender } = render(inDrawer(forSuite(withQe)));
    click(tabButton("QE agent"));
    expect(panelText()).toContain("The QE agent analyzed this suite");

    rerender(inDrawer(forSuite(withoutQe)));

    expect(tabLabels()).toStrictEqual([
      "Failing runs",
      "Top failures",
      "OCPBUGS",
    ]);
    const selected = queryAll(
      "button.pf-v6-c-tabs__link[aria-selected='true']",
    );
    expect(selected.map((tab) => text(tab))).toStrictEqual(["Failing runs"]);
    expect(panelText()).toBe("No hard failures in this window.");
  });
});
