import { beforeEach, describe, expect, it, vi } from "vitest";
import { build as buildFixture, qeArtifacts } from "@/testing/fixtures";
import { analyzeBuild } from "./analyze";
import { listRunObjects } from "./artifacts";
import { gcsGetText, type gcsListAll } from "./gcs";
import { fetchQeAgentArtifacts } from "./qeAgent";

vi.mock(import("./gcs"), () => ({
  gcsGetText: vi.fn<typeof gcsGetText>(),
  gcsListAll: vi.fn<typeof gcsListAll>(),
}));
vi.mock(import("./artifacts"), async (original) => ({
  ...(await original()),
  listRunObjects: vi.fn<typeof listRunObjects>(),
}));
vi.mock(import("./qeAgent"), () => ({
  fetchQeAgentArtifacts: vi.fn<typeof fetchQeAgentArtifacts>(),
}));

const target = buildFixture();
const pfx = target.objectPrefix;
const SUITE = "console/dev-console/cluster-customization.spec.ts";

function junitXml(cases: string[]): string {
  return `<?xml version="1.0" encoding="UTF-8"?><testsuites><testsuite name="${SUITE}">${cases.join("")}</testsuite></testsuites>`;
}

/** Playwright's raw file: the first attempt failed, the retry passed. */
const RETRIED = junitXml([
  '<testcase name="DC-01-TC01" classname="dev-console" time="4"><failure type="Error"><![CDATA[expect(received).toBe(expected)]]></failure></testcase>',
  '<testcase name="DC-01-TC01" classname="dev-console" time="3"/>',
]);
/** The same suite after the producer collapsed the retry — zero flakes. */
const COLLAPSED = junitXml([
  '<testcase name="DC-01-TC01" classname="dev-console" time="3"/>',
]);

/** Make `files` (keyed by path relative to the run prefix) the run's listing. */
function publish(files: Record<string, string>): void {
  vi.mocked(listRunObjects).mockResolvedValue(
    Object.keys(files).map((rel) => `${pfx}${rel}`),
  );
  vi.mocked(gcsGetText).mockImplementation((path) =>
    Promise.resolve(files[path.slice(pfx.length)] ?? null),
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(listRunObjects).mockResolvedValue([]);
  vi.mocked(fetchQeAgentArtifacts).mockResolvedValue(null);
});

describe("builds that are never fetched", () => {
  it.each(["PENDING", "ABORTED", "ERROR"] as const)(
    "excludes a %s build without listing its objects",
    async (result) => {
      const run = await analyzeBuild(buildFixture({ result }));
      expect(run).toStrictEqual({
        buildId: target.id,
        prowResult: result,
        sourcePaths: [],
        startedIso: target.startedIso,
        status: "excluded",
        suites: [],
      });
      expect(listRunObjects).not.toHaveBeenCalled();
      expect(gcsGetText).not.toHaveBeenCalled();
    },
  );
});

describe("object listing failures", () => {
  it("records an Error message and keeps the prow result", async () => {
    vi.mocked(listRunObjects).mockRejectedValue(new Error("GCS: HTTP 503"));
    const run = await analyzeBuild(target);
    expect(run.status).toBe("error");
    expect(run.error).toBe("GCS: HTTP 503");
    expect(run.prowResult).toBe("FAILURE");
    expect(run.sourcePaths).toStrictEqual([]);
    expect(run.suites).toStrictEqual([]);
  });

  it("stringifies a rejection that is not an Error", async () => {
    vi.mocked(listRunObjects).mockRejectedValue("socket hang up");
    const run = await analyzeBuild(target);
    expect(run.status).toBe("error");
    expect(run.error).toBe("socket hang up");
  });
});

describe("junit discovery over the run listing", () => {
  it("reports a finished build whose listing holds no junit", async () => {
    publish({ "artifacts/e2e-gcp-console/build-log.txt": "done" });
    const run = await analyzeBuild(target);
    expect(run.status).toBe("no-artifact");
    expect(run.sourcePaths).toStrictEqual([]);
    expect(run.suites).toStrictEqual([]);
    expect(gcsGetText).not.toHaveBeenCalled();
  });

  it("parses every junit file the listing exposes", async () => {
    publish({ "artifacts/e2e-gcp-console/junit-playwright.xml": RETRIED });
    const run = await analyzeBuild(target);
    expect(run.status).toBe("analyzed");
    expect(run.sourcePaths).toStrictEqual([
      "artifacts/e2e-gcp-console/junit-playwright.xml",
    ]);
    expect(run.suites).toHaveLength(1);
    expect(run.suites[0].name).toBe(SUITE);
    expect(run.suites[0].counts.flaked).toBe(1);
    expect(gcsGetText).toHaveBeenCalledWith(
      `${pfx}artifacts/e2e-gcp-console/junit-playwright.xml`,
    );
  });

  it("appends the missing separator to a prefix without a trailing slash", async () => {
    publish({ "junit.xml": COLLAPSED });
    const unslashed = buildFixture({ objectPrefix: pfx.slice(0, -1) });
    const run = await analyzeBuild(unslashed);
    expect(listRunObjects).toHaveBeenCalledWith(pfx.slice(0, -1));
    expect(run.sourcePaths).toStrictEqual(["junit.xml"]);
    expect(run.status).toBe("analyzed");
  });

  it("treats a vanished object as an empty file rather than a failure", async () => {
    vi.mocked(listRunObjects).mockResolvedValue([`${pfx}junit.xml`]);
    vi.mocked(gcsGetText).mockResolvedValue(null);
    const run = await analyzeBuild(target);
    expect(run.status).toBe("analyzed");
    expect(run.sourcePaths).toStrictEqual(["junit.xml"]);
    expect(run.suites).toStrictEqual([]);
    expect(run.error).toBeUndefined();
  });
});

describe("partially downloadable junit sets", () => {
  it("keeps the suites that parsed and reports the file that did not", async () => {
    vi.mocked(listRunObjects).mockResolvedValue([
      `${pfx}junit-a.xml`,
      `${pfx}junit-b.xml`,
    ]);
    vi.mocked(gcsGetText).mockImplementation((path) =>
      path.endsWith("junit-b.xml")
        ? Promise.reject(new Error("GCS: HTTP 500"))
        : Promise.resolve(RETRIED),
    );
    const run = await analyzeBuild(target);
    expect(run.status).toBe("analyzed");
    expect(run.sourcePaths).toStrictEqual(["junit-a.xml"]);
    expect(run.suites).toHaveLength(1);
    expect(run.error).toBe("Error: GCS: HTTP 500");
  });

  it("errors the run when no file at all could be read", async () => {
    vi.mocked(listRunObjects).mockResolvedValue([
      `${pfx}junit-a.xml`,
      `${pfx}junit-b.xml`,
    ]);
    vi.mocked(gcsGetText).mockRejectedValue(new Error("GCS: HTTP 500"));
    const run = await analyzeBuild(target);
    expect(run.status).toBe("error");
    expect(run.suites).toStrictEqual([]);
    expect(run.sourcePaths).toStrictEqual([]);
    expect(run.error).toBe("Error: GCS: HTTP 500; Error: GCS: HTTP 500");
  });
});

describe("one suite reported by two junit files in the same run", () => {
  it.each<{ files: Record<string, string>; label: string }>([
    {
      files: { "junit-a-raw.xml": RETRIED, "junit-b-standard.xml": COLLAPSED },
      label: "the retry-preserving file sorts first",
    },
    {
      files: { "junit-a-standard.xml": COLLAPSED, "junit-b-raw.xml": RETRIED },
      label: "the collapsed file sorts first",
    },
  ])(
    "keeps only the copy carrying the retries when $label",
    async ({ files }) => {
      publish(files);
      const run = await analyzeBuild(target);
      expect(run.sourcePaths).toHaveLength(2);
      expect(run.suites).toHaveLength(1);
      const [suite] = run.suites;
      expect(suite.name).toBe(SUITE);
      expect(suite.cases).toHaveLength(1);
      expect(suite.cases[0].attempts).toBe(2);
      expect(suite.cases[0].flaked).toBe(true);
      expect(suite.counts).toStrictEqual({
        failed: 0,
        flaked: 1,
        passed: 1,
        skipped: 0,
        total: 1,
      });
    },
  );

  it("keeps both suites when the files report different names", async () => {
    publish({
      "junit-a.xml": RETRIED,
      "junit-b.xml": junitXml([]).replace(SUITE, "console/other.spec.ts"),
    });
    const run = await analyzeBuild(target);
    expect(run.suites.map((s) => s.name)).toStrictEqual([
      SUITE,
      "console/other.spec.ts",
    ]);
  });
});

describe("QE-agent artifacts on a console run", () => {
  it("attaches the artifacts discovered in the same listing", async () => {
    const artifacts = qeArtifacts({ patchContent: "diff --git a b" });
    vi.mocked(fetchQeAgentArtifacts).mockResolvedValue(artifacts);
    publish({ "junit.xml": RETRIED });
    const run = await analyzeBuild(target);
    expect(run.status).toBe("analyzed");
    expect(run.qeAgent).toStrictEqual(artifacts);
    expect(run.qeAgentError).toBeUndefined();
    expect(fetchQeAgentArtifacts).toHaveBeenCalledWith([`${pfx}junit.xml`]);
  });

  it("attaches them to a run that produced no junit at all", async () => {
    const artifacts = qeArtifacts();
    vi.mocked(fetchQeAgentArtifacts).mockResolvedValue(artifacts);
    publish({ "build-log.txt": "done" });
    const run = await analyzeBuild(target);
    expect(run.status).toBe("no-artifact");
    expect(run.qeAgent).toStrictEqual(artifacts);
  });

  it("attaches them to an errored run", async () => {
    const artifacts = qeArtifacts();
    vi.mocked(fetchQeAgentArtifacts).mockResolvedValue(artifacts);
    vi.mocked(listRunObjects).mockResolvedValue([`${pfx}junit.xml`]);
    vi.mocked(gcsGetText).mockRejectedValue(new Error("GCS: HTTP 500"));
    const run = await analyzeBuild(target);
    expect(run.status).toBe("error");
    expect(run.qeAgent).toStrictEqual(artifacts);
  });

  it.each([
    {
      expected: "manifest is not JSON",
      thrown: new Error("manifest is not JSON"),
    },
    { expected: "aborted", thrown: "aborted" },
  ])(
    "records $expected as non-fatal and still analyzes the run",
    async ({ expected, thrown }) => {
      vi.mocked(fetchQeAgentArtifacts).mockRejectedValue(thrown);
      publish({ "junit.xml": RETRIED });
      const run = await analyzeBuild(target);
      expect(run.status).toBe("analyzed");
      expect(run.suites).toHaveLength(1);
      expect(run.qeAgent).toBeUndefined();
      expect(run.qeAgentError).toBe(expected);
    },
  );
});
