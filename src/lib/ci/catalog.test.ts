import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchCatalog, fetchJobLastRun } from "./catalog";
import { gcsListPage } from "./gcs";
import { catalogPrefix, REPOSITORIES } from "./repository";

vi.mock(import("./gcs"), () => ({ gcsListPage: vi.fn<typeof gcsListPage>() }));

const CONSOLE_REPO = REPOSITORIES["openshift/console"];
const JOB_NAME = "pull-ci-openshift-console-main-e2e-gcp-console";

const dir = (segment: string) => `pr-logs/directory/${segment}/`;

/** Queue one listing page per call, in order. */
function pages(
  ...responses: { prefixes?: string[]; items?: { updated?: string }[] }[]
) {
  const mock = vi.mocked(gcsListPage);
  for (const [index, response] of responses.entries()) {
    mock.mockResolvedValueOnce({
      items: (response.items ?? []).map((item, n) => ({
        name: `object-${index}-${n}`,
        ...item,
      })),
      prefixes: response.prefixes ?? [],
      nextPageToken:
        index === responses.length - 1 ? undefined : `cursor-${index + 1}`,
    });
  }
  return mock;
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe("branch and job discovery from the directory listing", () => {
  it("collects every job across paginated prefixes", async () => {
    pages(
      {
        prefixes: [
          dir("pull-ci-openshift-console-main-e2e-gcp-console"),
          dir("pull-ci-openshift-console-main-frontend"),
          dir("pull-ci-openshift-console-release-4.9-e2e-gcp-console"),
        ],
      },
      {
        prefixes: [
          dir("pull-ci-openshift-console-release-4.20-e2e-cypress"),
          dir("pull-ci-openshift-console-release-5.0-frontend"),
        ],
      },
    );

    const catalog = await fetchCatalog(CONSOLE_REPO);

    expect(catalog.map((entry) => entry.id)).toStrictEqual([
      "main",
      "release-5.0",
      "release-4.20",
      "release-4.9",
    ]);
    expect(catalog[0].jobs).toStrictEqual([
      {
        branch: "main",
        suffix: "e2e-gcp-console",
        name: JOB_NAME,
        lastRunIso: null,
      },
      {
        branch: "main",
        suffix: "frontend",
        name: "pull-ci-openshift-console-main-frontend",
        lastRunIso: null,
      },
    ]);
    expect(gcsListPage).toHaveBeenCalledTimes(2);
    expect(gcsListPage).toHaveBeenNthCalledWith(1, {
      prefix: "pr-logs/directory/pull-ci-openshift-console-",
      delimiter: "/",
      pageToken: undefined,
      fields: "prefixes,nextPageToken",
    });
    expect(gcsListPage).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ pageToken: "cursor-1" }),
    );
  });

  it("sorts release branches by version, not lexically", async () => {
    pages({
      prefixes: [
        dir("pull-ci-openshift-console-release-4.9-frontend"),
        dir("pull-ci-openshift-console-release-4.20-frontend"),
        dir("pull-ci-openshift-console-release-3.11-frontend"),
        dir("pull-ci-openshift-console-release-5.0-frontend"),
        dir("pull-ci-openshift-console-main-frontend"),
      ],
    });

    await expect(fetchCatalog(CONSOLE_REPO)).resolves.toMatchObject([
      { id: "main" },
      { id: "release-5.0" },
      { id: "release-4.20" },
      { id: "release-4.9" },
      { id: "release-3.11" },
    ]);
  });

  it("skips directories that are not branch-scoped jobs for this repo", async () => {
    pages({
      prefixes: [
        dir("pull-ci-openshift-console-images"),
        dir("pull-ci-openshift-console-4.19-e2e-gcp-console"),
        dir("pull-ci-openshift-console-operator-main-e2e-operator"),
        dir("pull-ci-openshift-console-main-frontend"),
      ],
    });

    await expect(fetchCatalog(CONSOLE_REPO)).resolves.toStrictEqual([
      {
        id: "main",
        jobs: [
          {
            branch: "main",
            suffix: "frontend",
            name: "pull-ci-openshift-console-main-frontend",
            lastRunIso: null,
          },
        ],
      },
    ]);
  });

  it("keeps one entry per job suffix when a prefix repeats across pages", async () => {
    pages(
      { prefixes: [dir("pull-ci-openshift-console-main-frontend")] },
      { prefixes: [dir("pull-ci-openshift-console-main-frontend")] },
    );
    const catalog = await fetchCatalog(CONSOLE_REPO);
    expect(catalog).toHaveLength(1);
    expect(catalog[0].jobs).toHaveLength(1);
  });

  it.each(Object.values(REPOSITORIES))(
    "discovers jobs for $repo",
    async (repo) => {
      const prefix = catalogPrefix(repo);
      pages({ prefixes: [`${prefix}main-e2e/`] });

      const catalog = await fetchCatalog(repo);

      expect(gcsListPage).toHaveBeenCalledWith(
        expect.objectContaining({ prefix }),
      );
      expect(catalog).toStrictEqual([
        {
          id: "main",
          jobs: [
            {
              branch: "main",
              suffix: "e2e",
              name: `${prefix.replace("pr-logs/directory/", "")}main-e2e`,
              lastRunIso: null,
            },
          ],
        },
      ]);
    },
  );
});

describe("last-run timestamps for a job directory", () => {
  it("requests the mtime field mask for the job's own prefix", async () => {
    pages({ items: [{ updated: "2026-11-20T00:00:00Z" }] });
    await fetchJobLastRun(JOB_NAME);
    expect(gcsListPage).toHaveBeenCalledWith({
      prefix: `pr-logs/directory/${JOB_NAME}/`,
      fields: "items(updated),nextPageToken",
      maxResults: 1000,
      pageToken: undefined,
    });
  });

  it("reports the newest mtime, ignoring objects that have none", async () => {
    pages({
      items: [
        { updated: "2026-11-20T00:00:00Z" },
        {},
        { updated: "2026-11-24T12:00:00Z" },
        { updated: "2026-11-21T00:00:00Z" },
      ],
    });
    await expect(fetchJobLastRun(JOB_NAME)).resolves.toBe(
      "2026-11-24T12:00:00Z",
    );
  });

  it("returns null when no object carries an mtime", async () => {
    pages({ items: [{}, {}] });
    await expect(fetchJobLastRun(JOB_NAME)).resolves.toBeNull();
  });

  it("follows pagination to a newer run on a later page", async () => {
    // GCS lists 19-digit build IDs lexicographically, so page 1 holds the
    // oldest runs; reading only it would badge a busy job as stale.
    pages(
      { items: [{ updated: "2026-01-02T00:00:00Z" }] },
      { items: [{ updated: "2026-06-15T00:00:00Z" }] },
      { items: [{ updated: "2026-11-24T12:00:00Z" }] },
    );
    await expect(fetchJobLastRun(JOB_NAME)).resolves.toBe(
      "2026-11-24T12:00:00Z",
    );
    expect(gcsListPage).toHaveBeenCalledTimes(3);
    expect(gcsListPage).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({ pageToken: "cursor-2" }),
    );
  });

  it("stops after the page cap on an endlessly paginated listing", async () => {
    let page = 0;
    vi.mocked(gcsListPage).mockImplementation(() => {
      page += 1;
      return Promise.resolve({
        items: [
          {
            name: `object-${page}`,
            updated: `2026-01-${String(page).padStart(2, "0")}T00:00:00Z`,
          },
        ],
        prefixes: [],
        nextPageToken: `cursor-${page}`,
      });
    });

    await expect(fetchJobLastRun(JOB_NAME)).resolves.toBe(
      "2026-01-20T00:00:00Z",
    );
    expect(gcsListPage).toHaveBeenCalledTimes(20);
  });

  it("reports no timestamp when the listing fails", async () => {
    vi.mocked(gcsListPage).mockRejectedValue(new Error("HTTP 403"));
    await expect(fetchJobLastRun(JOB_NAME)).resolves.toBeNull();
  });
});
