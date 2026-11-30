import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchBuildsInWindow, type ProwBuild, prowToBuild } from "./prow";
import { objectPrefixRE, REPOSITORIES } from "./repository";

const TEST_REPO = REPOSITORIES["openshift/console"];
const OBJECT_PREFIX_RE = objectPrefixRE(TEST_REPO);

const JOB_NAME = "pull-ci-openshift-console-release-5.0-e2e-gcp-console";
const BUILD_ID = "2097545731324776448";
const RELATIVE_PATH = `pr-logs/pull/openshift_console/17149/${JOB_NAME}/${BUILD_ID}`;

function makeRaw(
  spyglassLink: string,
  overrides: Partial<ProwBuild> = {},
): ProwBuild {
  return {
    SpyglassLink: spyglassLink,
    ID: BUILD_ID,
    Started: "2026-09-01T00:00:00Z",
    Duration: 60_000_000_000,
    Result: "FAILURE",
    ...overrides,
  };
}

describe("prowToBuild — bucket rename edge case", () => {
  it("strips the current bucket name into a valid relative objectPrefix", () => {
    const raw = makeRaw(
      `/view/gs/test-platform-results-public/${RELATIVE_PATH}`,
    );
    const build = prowToBuild(raw, JOB_NAME);
    expect(build.objectPrefix).toBe(`${RELATIVE_PATH}/`);
    expect(OBJECT_PREFIX_RE.test(build.objectPrefix)).toBe(true);
  });

  it("strips an old/renamed bucket name the same way (regression: bucket migration)", () => {
    // Older prow job-history entries can still reference a bucket that has
    // since been retired. Historically the strip was pinned to the literal
    // current bucket name, so this case left objectPrefix as
    // "/view/gs/origin-ci-test/pr-logs/..." — which failed the API route's
    // objectPrefixRE validation and 400'd the entire analyze batch.
    const raw = makeRaw(`/view/gs/origin-ci-test/${RELATIVE_PATH}`);
    const build = prowToBuild(raw, JOB_NAME);
    expect(build.objectPrefix).toBe(`${RELATIVE_PATH}/`);
    expect(OBJECT_PREFIX_RE.test(build.objectPrefix)).toBe(true);
  });

  it("produces the same objectPrefix regardless of which bucket the link names", () => {
    const current = prowToBuild(
      makeRaw(`/view/gs/test-platform-results-public/${RELATIVE_PATH}`),
      JOB_NAME,
    );
    const retired = prowToBuild(
      makeRaw(`/view/gs/some-other-retired-bucket/${RELATIVE_PATH}`),
      JOB_NAME,
    );
    expect(retired.objectPrefix).toBe(current.objectPrefix);
  });

  it("normalizes a missing trailing slash", () => {
    const raw = makeRaw(
      `/view/gs/test-platform-results-public/${RELATIVE_PATH}`,
    );
    const build = prowToBuild(raw, JOB_NAME);
    expect(build.objectPrefix.endsWith("/")).toBe(true);
  });

  it("preserves the original bucket in the human-facing spyglassUrl", () => {
    const raw = makeRaw(`/view/gs/origin-ci-test/${RELATIVE_PATH}`);
    const build = prowToBuild(raw, JOB_NAME);
    expect(build.spyglassUrl).toBe(
      `https://prow.ci.openshift.org/view/gs/origin-ci-test/${RELATIVE_PATH}`,
    );
  });
});

const SPYGLASS_LINK = `/view/gs/test-platform-results-public/${RELATIVE_PATH}`;

function buildsScript(raw: ProwBuild[]): string {
  return `var allBuilds = ${JSON.stringify(raw)};\n`;
}

function serve(html: string, init?: ResponseInit) {
  const fetchMock = vi
    .fn<typeof fetch>()
    .mockResolvedValue(new Response(html, init));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function history() {
  const pages = Array.from({ length: 13 }, (_, index) => {
    const id = (BigInt(BUILD_ID) - BigInt(index)).toString();
    const next = (BigInt(BUILD_ID) - BigInt(index + 1)).toString();
    const raw = makeRaw(
      `/view/gs/test-platform-results-public/${RELATIVE_PATH}`,
      {
        ID: id,
        Started: new Date(Date.UTC(2026, 9, 13 - index)).toISOString(),
      },
    );
    return {
      id,
      html: `var allBuilds = ${JSON.stringify([raw])};\n<a href="?buildId=${next}">Older</a>`,
    };
  });
  const fetchMock = vi.fn<typeof fetch>().mockImplementation((input) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    const id = new URL(url).searchParams.get("buildId");
    const page =
      id === null ? pages[0] : pages.find((entry) => entry.id === id);
    if (!page) {
      throw new Error("Unexpected pagination cursor");
    }
    return Promise.resolve(new Response(page.html));
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("job-history pagination limits", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("keeps the default eight-page cap for dashboard calls", async () => {
    const fetchMock = history();
    const result = await fetchBuildsInWindow({
      jobName: JOB_NAME,
      cutoffMs: Date.UTC(2026, 9, 3),
    });
    expect(result.truncated).toBe(true);
    expect(result.pagesFetched).toBe(8);
    expect(fetchMock).toHaveBeenCalledTimes(8);
  });

  it("stops at the first page that has no older-runs link", async () => {
    const fetchMock = serve(buildsScript([makeRaw(SPYGLASS_LINK)]));
    const result = await fetchBuildsInWindow({
      jobName: JOB_NAME,
      cutoffMs: Date.UTC(2026, 0, 1),
    });
    expect(result.builds).toHaveLength(1);
    expect(result.truncated).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("follows the highest older-runs cursor below the oldest build", async () => {
    const oldest = BigInt(BUILD_ID);
    const near = (oldest - 1n).toString();
    const far = (oldest - 2n).toString();
    const newer = (oldest + 1n).toString();
    const links = [newer, near, far, near]
      .map((id) => `<a href="?buildId=${id}">page</a>`)
      .join("");
    const first = `${buildsScript([makeRaw(SPYGLASS_LINK)])}${links}`;
    const fetchMock = serve("<html>no builds</html>");
    fetchMock.mockResolvedValueOnce(new Response(first));

    const result = await fetchBuildsInWindow({
      jobName: JOB_NAME,
      cutoffMs: Date.UTC(2026, 0, 1),
    });
    expect(result.pagesFetched).toBe(2);
    const [, secondCall] = fetchMock.mock.calls;
    const [secondUrl] = secondCall;
    expect(typeof secondUrl === "string" ? secondUrl : "").toContain(
      `?buildId=${near}`,
    );
  });

  it("can continue beyond eight pages to cover the PNG's requested window", async () => {
    const fetchMock = history();
    const result = await fetchBuildsInWindow({
      jobName: JOB_NAME,
      cutoffMs: Date.UTC(2026, 9, 3),
      maxPages: 32,
    });
    expect(result.truncated).toBe(false);
    expect(result.pagesFetched).toBe(12);
    expect(result.builds).toHaveLength(11);
    expect(result.builds.at(-1)?.id).toBe((BigInt(BUILD_ID) - 10n).toString());
    expect(fetchMock).toHaveBeenCalledTimes(12);
  });
});

describe("job-history page parsing", () => {
  afterEach(() => vi.unstubAllGlobals());

  const window = { jobName: JOB_NAME, cutoffMs: Date.UTC(2026, 0, 1) };

  it("stops when the page embeds no allBuilds array", async () => {
    const fetchMock = serve("<html>job history is empty</html>");
    const result = await fetchBuildsInWindow(window);
    expect(result.builds).toStrictEqual([]);
    expect(result.pagesFetched).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("stops when the embedded JSON is malformed", async () => {
    serve("var allBuilds = [this is not json];\n");
    const result = await fetchBuildsInWindow(window);
    expect(result.builds).toStrictEqual([]);
  });

  it("stops when the oldest entry on a page is not an object", async () => {
    serve("var allBuilds = [null];\n");
    const result = await fetchBuildsInWindow(window);
    expect(result.builds).toStrictEqual([]);
  });

  it("throws when prow rejects the request", async () => {
    serve("forbidden", { status: 403 });
    await expect(fetchBuildsInWindow(window)).rejects.toThrow(
      `Prow job-history ${JOB_NAME}: HTTP 403`,
    );
  });

  it("skips builds older than the cutoff and stops at the first one", async () => {
    serve(buildsScript([makeRaw(SPYGLASS_LINK, { Started: "" })]));
    const result = await fetchBuildsInWindow(window);
    expect(result.builds).toStrictEqual([]);
    expect(result.pagesFetched).toBe(1);
  });
});

describe("prow metadata defaults", () => {
  it("falls back when result, start time, and duration are absent", () => {
    const partial = {
      SpyglassLink: SPYGLASS_LINK,
      ID: BUILD_ID,
      Started: "",
    } as ProwBuild;
    const build = prowToBuild(partial, JOB_NAME);
    expect(build.result).toBe("ERROR");
    expect(build.startedMs).toBe(0);
    expect(build.durationMs).toBe(0);
    expect(build.prNumber).toBeNull();
    expect(build.baseRef).toBe("");
  });

  it("reads the first pull request's metadata", () => {
    const raw = makeRaw(SPYGLASS_LINK, {
      Refs: {
        base_ref: "release-5.0",
        pulls: [{ number: 17_149, author: "someone", title: "Fix it" }],
      },
    });
    const build = prowToBuild(raw, JOB_NAME);
    expect(build.prNumber).toBe(17_149);
    expect(build.prAuthor).toBe("someone");
    expect(build.prTitle).toBe("Fix it");
    expect(build.baseRef).toBe("release-5.0");
  });
});
