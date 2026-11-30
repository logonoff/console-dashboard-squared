// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AGGREGATE_BRANCH } from "@/lib/ci/constants";
import type { Analysis, DevVersionResult, SuiteStat } from "@/lib/ci/types";
import { analysis, consoleRepo, jobRef, suiteStat } from "@/testing/fixtures";
import {
  byText,
  click,
  queryAll,
  render,
  text,
  unmountAll,
} from "@/testing/render";
import { BulkTriageModal } from "./BulkTriageModal";

afterEach(() => {
  unmountAll();
  vi.unstubAllGlobals();
});

const devVersion: DevVersionResult = {
  version: "5.1",
  jiraVersion: "5.1.0",
  sourceBranch: "release-5.1",
  resolvedVia: "sha",
};

const actionable = (name: string, overrides: Partial<SuiteStat> = {}) =>
  suiteStat({
    name,
    appearedIn: 10,
    failedIn: 4,
    flakedIn: 0,
    failureRate: 0.4,
    flakeRate: 0,
    unhealthyRate: 0.4,
    distinctPRs: 3,
    ...overrides,
  });

const ONE_SUITE = [actionable("console/crud/alertmanager.spec.ts")];
const TWO_SUITES = [
  actionable("console/crud/alertmanager.spec.ts"),
  actionable("console/crud/other-routes.spec.ts"),
];

const modal = (
  props: Partial<{
    isOpen: boolean;
    analysis: Analysis;
    showLowSample: boolean;
    showCiSteps: boolean;
    qeFixesOnly: boolean;
    onClose: () => void;
  }> = {},
) => (
  <BulkTriageModal
    isOpen={props.isOpen ?? true}
    onClose={props.onClose ?? (() => {})}
    analysis={props.analysis ?? analysis({ suites: ONE_SUITE })}
    devVersion={devVersion}
    repo={consoleRepo}
    showLowSample={props.showLowSample ?? false}
    showCiSteps={props.showCiSteps ?? false}
    qeFixesOnly={props.qeFixesOnly ?? false}
  />
);

const fieldValues = (): string[] =>
  queryAll<HTMLInputElement>("input").map((input) => input.value);

const apiUrlField = (): string =>
  fieldValues().find((value) => value.includes("/api/bulk-prompt")) ?? "";

const promptField = (): string =>
  fieldValues().find((value) => value.startsWith("# OCPBUGS")) ?? "";

describe("bulk triage modal visibility", () => {
  it("renders nothing while closed", () => {
    render(modal({ isOpen: false }));
    expect(text()).toBe("");
    expect(queryAll("input")).toHaveLength(0);
  });

  it("shows the heading, the prompt and the API endpoint once open", () => {
    render(modal());
    expect(text()).toContain("Bulk OCPBUGS triage prompt");
    expect(text()).toContain(
      "The dashboard itself does not create any JIRA issues.",
    );
    expect(promptField()).toContain(
      "# OCPBUGS bulk triage — OpenShift Console CI watcher",
    );
    expect(promptField()).toContain("console/crud/alertmanager.spec.ts");
  });

  it("calls back when the footer Close button is pressed", () => {
    const onClose = vi.fn<() => void>();
    render(modal({ onClose }));
    click(byText("Close", "button"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("bulk triage modal suite count", () => {
  it("uses the singular form for one actionable suite", () => {
    render(modal());
    expect(text()).toContain(
      "This prompt covers all 1 suite with an unhealthy rate ≥ 10%.",
    );
  });

  it("uses the plural form for more than one actionable suite", () => {
    render(modal({ analysis: analysis({ suites: TWO_SUITES }) }));
    expect(text()).toContain(
      "This prompt covers all 2 suites with an unhealthy rate ≥ 10%.",
    );
  });

  it("counts only suites the filter switches keep", () => {
    const suites = [
      actionable("console/crud/alertmanager.spec.ts"),
      actionable("step-graph", { origin: "ci-operator" }),
      actionable("console/crud/rare.spec.ts", { distinctPRs: 1 }),
    ];
    render(modal({ analysis: analysis({ suites }) }));
    expect(text()).toContain("all 1 suite with");
  });
});

describe("bulk triage modal filter wording", () => {
  it("names the included categories when both switches are on", () => {
    render(modal({ showLowSample: true, showCiSteps: true }));
    expect(text()).toContain(
      "(including low-sample & healthy suites and CI step results).",
    );
  });

  it("names a single included category", () => {
    render(modal({ showCiSteps: true }));
    expect(text()).toContain("(including CI step results).");
  });

  it("states the QE-agent restriction", () => {
    render(modal({ qeFixesOnly: true }));
    expect(text()).toContain("restricted to suites with QE-agent fix patches");
    expect(text()).toContain("all 0 suites with");
  });
});

describe("bulk triage modal API endpoint", () => {
  it("carries the repo, window and job with the switches off", () => {
    render(modal());
    expect(apiUrlField()).toBe(
      `${window.location.origin}/api/bulk-prompt?repo=openshift%2Fconsole&days=14` +
        `&job=pull-ci-openshift-console-main-e2e-gcp-console`,
    );
  });

  it("mirrors every switch the dashboard has on", () => {
    render(
      modal({ showLowSample: true, showCiSteps: true, qeFixesOnly: true }),
    );
    expect(apiUrlField()).toBe(
      `${window.location.origin}/api/bulk-prompt?repo=openshift%2Fconsole&days=14` +
        `&job=pull-ci-openshift-console-main-e2e-gcp-console` +
        `&showLowSample=1&showCiSteps=1&qeFixesOnly=1`,
    );
  });

  it("renders server-side without a window object", () => {
    const serverScope: { window?: Window } = {};
    vi.stubGlobal("window", serverScope.window);
    const markup = renderToStaticMarkup(modal());
    vi.unstubAllGlobals();
    expect(markup).toBe("");
  });

  it("sends the job suffix instead of the job name in aggregate mode", () => {
    const aggregate = analysis({
      job: jobRef({ branch: AGGREGATE_BRANCH }),
      suites: ONE_SUITE,
    });
    render(modal({ analysis: aggregate }));
    expect(apiUrlField()).toBe(
      `${window.location.origin}/api/bulk-prompt?repo=openshift%2Fconsole&days=14` +
        `&suffix=e2e-gcp-console`,
    );
  });
});
