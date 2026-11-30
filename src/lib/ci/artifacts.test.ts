import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  discoverJunitPaths,
  isCiOperatorJunit,
  junitPathsFromListing,
  listRunObjects,
} from "./artifacts";
import { gcsListAll } from "./gcs";

vi.mock(import("./gcs"), () => ({ gcsListAll: vi.fn<typeof gcsListAll>() }));

const RUN_PREFIX =
  "pr-logs/pull/openshift_console/17377/pull-ci-openshift-console-main-e2e-gcp-console/2112292663146319872/";

function list(paths: string[]) {
  // oxlint-disable-next-line typescript/require-await -- the mock must be an async generator to match gcsListAll's type
  vi.mocked(gcsListAll).mockImplementation(async function* listed() {
    yield* paths;
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  list([]);
});

describe("full run listing materialization", () => {
  it("collects every object the listing yields, in order", async () => {
    list([`${RUN_PREFIX}junit.xml`, `${RUN_PREFIX}build-log.txt`]);
    await expect(listRunObjects(RUN_PREFIX)).resolves.toStrictEqual([
      `${RUN_PREFIX}junit.xml`,
      `${RUN_PREFIX}build-log.txt`,
    ]);
    expect(gcsListAll).toHaveBeenCalledWith(RUN_PREFIX);
  });

  it("returns nothing for a run whose prefix holds no objects", async () => {
    await expect(listRunObjects(RUN_PREFIX)).resolves.toStrictEqual([]);
  });
});

describe("junit filtering of a run listing", () => {
  it("strips the run prefix and sorts the surviving paths", () => {
    const names = [
      `${RUN_PREFIX}artifacts/e2e-gcp-console/junit.xml`,
      `${RUN_PREFIX}build-log.txt`,
      `${RUN_PREFIX}junit-playwright.xml`,
      `${RUN_PREFIX}artifacts/e2e-gcp-console/screenshot.png`,
    ];
    expect(junitPathsFromListing(names, RUN_PREFIX)).toStrictEqual([
      "artifacts/e2e-gcp-console/junit.xml",
      "junit-playwright.xml",
    ]);
  });

  it("returns an empty list when nothing matches", () => {
    expect(
      junitPathsFromListing([`${RUN_PREFIX}build-log.txt`], RUN_PREFIX),
    ).toStrictEqual([]);
  });
});

describe("junit discovery for a build prefix", () => {
  it("lists the prefix as given when it already ends in a slash", async () => {
    list([`${RUN_PREFIX}junit.xml`]);
    await expect(discoverJunitPaths(RUN_PREFIX)).resolves.toStrictEqual([
      "junit.xml",
    ]);
    expect(gcsListAll).toHaveBeenCalledWith(RUN_PREFIX);
  });

  it("appends the missing trailing slash before listing", async () => {
    const unslashed = RUN_PREFIX.slice(0, -1);
    list([`${RUN_PREFIX}artifacts/junit_operator.xml`]);
    await expect(discoverJunitPaths(unslashed)).resolves.toStrictEqual([
      "artifacts/junit_operator.xml",
    ]);
    expect(gcsListAll).toHaveBeenCalledWith(RUN_PREFIX);
  });
});

describe("ci-operator step-graph detection", () => {
  it("recognizes the step graph suite by name", () => {
    expect(isCiOperatorJunit("step graph")).toBe(true);
  });

  it.each(["step-graph", "Step Graph", "console/crud/other-routes.spec.ts"])(
    "treats %s as a real test suite",
    (name) => {
      expect(isCiOperatorJunit(name)).toBe(false);
    },
  );
});
