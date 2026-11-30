import { describe, expect, it } from "vitest";
import { dptoolsUrl, gcsObjectUrl, jiraSearchUrl } from "./links";

describe("dptools search URL", () => {
  it("converts the window in days to the maxAge hours dptools expects", () => {
    const url = new URL(
      dptoolsUrl({
        searchTerm: "console/crud/other-routes.spec.ts",
        jobName: "pull-ci-openshift-console-main-e2e-gcp-console",
        windowDays: 14,
      }),
    );
    expect(url.origin).toBe("https://search.dptools.openshift.org");
    expect(url.searchParams.get("maxAge")).toBe("336h");
    expect(url.searchParams.get("search")).toBe(
      "console/crud/other-routes.spec.ts",
    );
    expect(url.searchParams.get("name")).toBe(
      "pull-ci-openshift-console-main-e2e-gcp-console",
    );
    expect(url.searchParams.get("type")).toBe("junit");
  });

  it("percent-encodes a search term containing regex and URL metacharacters", () => {
    const raw = dptoolsUrl({
      searchTerm: "a b&c=d#e/f?g",
      jobName: "pull-ci-openshift-console-.*-e2e-gcp-console",
      windowDays: 7,
    });
    expect(raw).not.toContain("a b&c=d#e");
    expect(new URL(raw).searchParams.get("search")).toBe("a b&c=d#e/f?g");
    expect(new URL(raw).searchParams.get("name")).toBe(
      "pull-ci-openshift-console-.*-e2e-gcp-console",
    );
  });
});

describe("JIRA search URL", () => {
  it("encodes the JQL into the query string", () => {
    const jql = 'project = OCPBUGS AND text ~ "flake"';
    expect(jiraSearchUrl(jql)).toBe(
      `https://redhat.atlassian.net/issues/?jql=${encodeURIComponent(jql)}`,
    );
    expect(new URL(jiraSearchUrl(jql)).searchParams.get("jql")).toBe(jql);
  });
});

describe("GCS browse URL", () => {
  it("prefixes the public results bucket", () => {
    expect(gcsObjectUrl("pr-logs/pull/openshift_console/1/job/2/x.json")).toBe(
      "https://gcs.ci.openshift.org/gcs/test-platform-results-public/pr-logs/pull/openshift_console/1/job/2/x.json",
    );
  });

  it("preserves a trailing slash so directories are listed", () => {
    expect(gcsObjectUrl("a/b/")).toMatch(/\/a\/b\/$/u);
  });
});
