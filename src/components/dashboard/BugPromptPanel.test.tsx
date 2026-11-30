// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import type { DevVersionResult } from "@/lib/ci/types";
import { analysis, consoleRepo, suiteStat } from "@/testing/fixtures";
import {
  byLabel,
  byText,
  click,
  query,
  render,
  text,
  unmountAll,
} from "@/testing/render";
import { BugPromptPanel } from "./BugPromptPanel";

afterEach(() => {
  unmountAll();
});

const devVersion: DevVersionResult = {
  version: "5.1",
  jiraVersion: "5.1.0",
  sourceBranch: "release-5.1",
  resolvedVia: "sha",
};

const suite = suiteStat({ name: "console/crud/alertmanager.spec.ts" });

const panel = (
  <BugPromptPanel
    analysis={analysis({ suites: [suite] })}
    suite={suite}
    devVersion={devVersion}
    repo={consoleRepo}
  />
);

describe("single-suite triage prompt panel", () => {
  it("puts the generated markdown in the clipboard-copy input", () => {
    const { container } = render(panel);
    const input = query("input", container) as HTMLInputElement;
    expect(input.value).toContain(
      "# OCPBUGS triage — OpenShift Console CI watcher",
    );
    expect(input.value).toContain("console/crud/alertmanager.spec.ts");
    expect(input.readOnly).toBe(true);
  });

  it("repeats the markdown in the expanded content when the toggle is opened", () => {
    const { container } = render(panel);
    click(byLabel("Show content", container));
    expect(text(container)).toContain(
      "## Step 1 — search for an existing bug.",
    );
  });

  it("links the JIRA pre-check search to the narrow JQL query", () => {
    const { container } = render(panel);
    const link = byText(
      "Pre-check: search JIRA for existing bug",
      "a",
      container,
    );
    const href = link.getAttribute("href") ?? "";
    expect(href.startsWith("https://redhat.atlassian.net/issues/?jql=")).toBe(
      true,
    );
    expect(decodeURIComponent(href)).toContain("alertmanager.spec.ts");
    expect(decodeURIComponent(href)).toContain("Management Console");
    expect(link.getAttribute("target")).toBe("_blank");
  });

  it("explains that the dashboard files nothing itself", () => {
    const { container } = render(panel);
    expect(text(container)).toContain("OCPBUGS — LLM triage prompt");
    expect(text(container)).toContain(
      "The dashboard itself does not create any JIRA issues.",
    );
  });
});
