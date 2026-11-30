import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  GCS_AUTH_HINT,
  gcsGetBuffer,
  gcsGetText,
  gcsListAll,
  gcsListPage,
} from "./gcs";
import {
  getGoogleAccessToken,
  invalidateGoogleAccessToken,
} from "./googleAuth";

vi.mock(import("./googleAuth"), () => ({
  getGoogleAccessToken: vi.fn<typeof getGoogleAccessToken>(),
  invalidateGoogleAccessToken: vi.fn<typeof invalidateGoogleAccessToken>(),
}));

const LIST_ENDPOINT =
  "https://storage.googleapis.com/storage/v1/b/test-platform-results-public/o";
const MEDIA_ROOT =
  "https://storage.googleapis.com/test-platform-results-public";
const OVER_CAP_BYTES = 25 * 1024 * 1024 + 1;

const fetchMock = vi.fn<typeof fetch>();

const requestedTarget = (index = 0): string => {
  const [input] = fetchMock.mock.calls[index];
  return typeof input === "string"
    ? input
    : input instanceof URL
      ? input.href
      : input.url;
};

const requestedUrl = (index = 0): URL => new URL(requestedTarget(index));

const requestHeaders = (index = 0): Record<string, string> =>
  (fetchMock.mock.calls[index][1]?.headers ?? {}) as Record<string, string>;

/**
 * A minimal Response stand-in: lets a test control content-length, the
 * downloaded byte count, and a failing body read without allocating 25 MB.
 */
function stubResponse(init: {
  status?: number;
  contentLength?: string;
  body?: ArrayBuffer | { byteLength: number };
  text?: () => Promise<string>;
}): Response {
  const status = init.status ?? 200;
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: () => init.contentLength ?? null },
    text: init.text ?? (() => Promise.resolve("")),
    arrayBuffer: () => Promise.resolve(init.body ?? new ArrayBuffer(0)),
  } as unknown as Response;
}

const downloaders = [
  { kind: "text", download: gcsGetText as (p: string) => Promise<unknown> },
  { kind: "buffer", download: gcsGetBuffer as (p: string) => Promise<unknown> },
];

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("fetch", fetchMock);
  vi.mocked(getGoogleAccessToken).mockResolvedValue(null);
  fetchMock.mockResolvedValue(Response.json({}));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("GCS list request construction", () => {
  it("asks for a flat page with the default limit and field mask", async () => {
    await gcsListPage({ prefix: "pr-logs/directory/pull-ci-" });
    const url = requestedUrl();
    expect(`${url.origin}${url.pathname}`).toBe(LIST_ENDPOINT);
    expect(url.searchParams.get("prefix")).toBe("pr-logs/directory/pull-ci-");
    expect(url.searchParams.get("maxResults")).toBe("1000");
    expect(url.searchParams.get("fields")).toBe(
      "items(name,size,updated),prefixes,nextPageToken",
    );
    expect(url.searchParams.has("delimiter")).toBe(false);
    expect(url.searchParams.has("pageToken")).toBe(false);
  });

  it("passes the delimiter, cursor, limit and field mask through", async () => {
    await gcsListPage({
      prefix: "pr-logs/directory/",
      delimiter: "/",
      pageToken: "cursor-1",
      maxResults: 25,
      fields: "prefixes,nextPageToken",
    });
    const url = requestedUrl();
    expect(url.searchParams.get("delimiter")).toBe("/");
    expect(url.searchParams.get("pageToken")).toBe("cursor-1");
    expect(url.searchParams.get("maxResults")).toBe("25");
    expect(url.searchParams.get("fields")).toBe("prefixes,nextPageToken");
  });

  it("sends the request anonymously when no credential is available", async () => {
    await gcsListPage({ prefix: "p/" });
    const headers = requestHeaders();
    expect(headers["User-Agent"]).toBe("console-dashboard-squared/1.0");
    expect(headers.Authorization).toBeUndefined();
  });

  it("attaches a bearer token when one is available", async () => {
    vi.mocked(getGoogleAccessToken).mockResolvedValue("minted-token");
    await gcsListPage({ prefix: "p/" });
    expect(requestHeaders().Authorization).toBe("Bearer minted-token");
  });
});

describe("GCS list response handling", () => {
  it("returns the items, prefixes and cursor the API reported", async () => {
    fetchMock.mockResolvedValue(
      Response.json({
        items: [{ name: "a", size: "12", updated: "2026-01-01T00:00:00Z" }],
        prefixes: ["pr-logs/directory/pull-ci-x/"],
        nextPageToken: "cursor-2",
      }),
    );
    await expect(gcsListPage({ prefix: "p/" })).resolves.toStrictEqual({
      items: [{ name: "a", size: "12", updated: "2026-01-01T00:00:00Z" }],
      prefixes: ["pr-logs/directory/pull-ci-x/"],
      nextPageToken: "cursor-2",
    });
  });

  it("defaults an empty payload to empty collections", async () => {
    await expect(gcsListPage({ prefix: "p/" })).resolves.toStrictEqual({
      items: [],
      prefixes: [],
      nextPageToken: undefined,
    });
  });

  it("walks every page of a flat listing", async () => {
    fetchMock
      .mockResolvedValueOnce(
        Response.json({
          items: [{ name: "one" }, { name: "two" }],
          nextPageToken: "cursor-2",
        }),
      )
      .mockResolvedValueOnce(Response.json({ items: [{ name: "three" }] }));

    const names: string[] = [];
    for await (const name of gcsListAll("run/")) {
      names.push(name);
    }

    expect(names).toStrictEqual(["one", "two", "three"]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(requestedUrl(0).searchParams.get("fields")).toBe(
      "items(name),nextPageToken",
    );
    expect(requestedUrl(0).searchParams.has("pageToken")).toBe(false);
    expect(requestedUrl(1).searchParams.get("pageToken")).toBe("cursor-2");
  });
});

describe("GCS error reporting", () => {
  it("explains how to authenticate when the bucket refuses the request", async () => {
    fetchMock.mockResolvedValue(new Response("denied", { status: 403 }));
    await expect(gcsListPage({ prefix: "p/" })).rejects.toThrow(
      `GCS list p/: HTTP 403 — ${GCS_AUTH_HINT} denied`,
    );
  });

  it("reports other statuses verbatim, truncated to 200 characters", async () => {
    fetchMock.mockResolvedValue(new Response("x".repeat(250), { status: 500 }));
    await expect(gcsListPage({ prefix: "p/" })).rejects.toThrow(
      `GCS list p/: HTTP 500 ${"x".repeat(200)}`,
    );
  });

  it("still reports the status when the error body cannot be read", async () => {
    fetchMock.mockResolvedValue(
      stubResponse({
        status: 500,
        text: () => Promise.reject(new Error("socket closed")),
      }),
    );
    await expect(gcsListPage({ prefix: "p/" })).rejects.toThrow(
      "GCS list p/: HTTP 500 ",
    );
  });

  it.each(downloaders)(
    "surfaces the auth hint for a refused $kind download",
    async ({ download }) => {
      fetchMock.mockResolvedValue(new Response("nope", { status: 401 }));
      await expect(download("a/b.xml")).rejects.toThrow(
        `GCS get a/b.xml: HTTP 401 — ${GCS_AUTH_HINT} nope`,
      );
    },
  );

  it.each(downloaders)(
    "reports a plain server error for a failed $kind download",
    async ({ download }) => {
      fetchMock.mockResolvedValue(
        stubResponse({
          status: 500,
          text: () => Promise.reject(new Error("socket closed")),
        }),
      );
      await expect(download("a/b.xml")).rejects.toThrow(
        "GCS get a/b.xml: HTTP 500 ",
      );
    },
  );
});

describe("transient failure retries", () => {
  it.each([429, 502, 503, 504])(
    "retries after HTTP %i and returns the eventual success",
    async (status) => {
      vi.useFakeTimers();
      fetchMock
        .mockResolvedValueOnce(new Response("busy", { status }))
        .mockResolvedValueOnce(Response.json({ items: [{ name: "a" }] }));

      const pending = gcsListPage({ prefix: "p/" });
      await vi.runAllTimersAsync();

      await expect(pending).resolves.toMatchObject({
        items: [{ name: "a" }],
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    },
  );

  it("gives up after three attempts and reports the last status", async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValue(new Response("busy", { status: 503 }));

    const pending = gcsListPage({ prefix: "p/" });
    void vi.runAllTimersAsync();
    await expect(pending).rejects.toThrow("GCS list p/: HTTP 503");

    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("does not retry a status that will not change on its own", async () => {
    fetchMock.mockResolvedValue(new Response("bad", { status: 400 }));
    await expect(gcsListPage({ prefix: "p/" })).rejects.toThrow("HTTP 400");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("expired credential recovery", () => {
  it("re-mints the token once and retries after a 401", async () => {
    vi.mocked(getGoogleAccessToken)
      .mockResolvedValueOnce("stale-token")
      .mockResolvedValueOnce("fresh-token");
    fetchMock
      .mockResolvedValueOnce(new Response("expired", { status: 401 }))
      .mockResolvedValueOnce(Response.json({ items: [] }));

    await expect(gcsListPage({ prefix: "p/" })).resolves.toMatchObject({
      items: [],
    });
    expect(invalidateGoogleAccessToken).toHaveBeenCalledTimes(1);
    expect(requestHeaders(0).Authorization).toBe("Bearer stale-token");
    expect(requestHeaders(1).Authorization).toBe("Bearer fresh-token");
  });

  it("stops re-minting once the retries are spent", async () => {
    vi.mocked(getGoogleAccessToken).mockResolvedValue("stale-token");
    fetchMock.mockResolvedValue(new Response("expired", { status: 401 }));

    await expect(gcsListPage({ prefix: "p/" })).rejects.toThrow("HTTP 401");
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(invalidateGoogleAccessToken).toHaveBeenCalledTimes(2);
  });

  it("does not re-mint a 401 that arrived without a token", async () => {
    fetchMock.mockResolvedValue(new Response("anonymous", { status: 401 }));
    await expect(gcsListPage({ prefix: "p/" })).rejects.toThrow(GCS_AUTH_HINT);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(invalidateGoogleAccessToken).not.toHaveBeenCalled();
  });
});

describe("GCS object download", () => {
  it.each(downloaders)(
    "percent-encodes the object path but keeps the separators ($kind)",
    async ({ download }) => {
      await download("pr-logs/pull/a b/duplicated deps.junit.xml");
      expect(requestedTarget()).toBe(
        `${MEDIA_ROOT}/pr-logs/pull/a%20b/duplicated%20deps.junit.xml`,
      );
    },
  );

  it.each(downloaders)(
    "returns null for an object that is not there ($kind)",
    async ({ download }) => {
      fetchMock.mockResolvedValue(new Response("", { status: 404 }));
      await expect(download("a/b.xml")).resolves.toBeNull();
    },
  );

  it.each(downloaders)(
    "rejects a download the headers announce as oversized ($kind)",
    async ({ download }) => {
      fetchMock.mockResolvedValue(
        stubResponse({ contentLength: String(OVER_CAP_BYTES) }),
      );
      await expect(download("a/b.xml")).rejects.toThrow(
        `GCS get a/b.xml: too large (${OVER_CAP_BYTES} bytes)`,
      );
    },
  );

  it.each(downloaders)(
    "rejects an unannounced body that exceeds the cap ($kind)",
    async ({ download }) => {
      fetchMock.mockResolvedValue(
        stubResponse({ body: { byteLength: OVER_CAP_BYTES } }),
      );
      await expect(download("a/b.xml")).rejects.toThrow(
        "GCS get a/b.xml: too large after download",
      );
    },
  );

  it("decodes a text object", async () => {
    fetchMock.mockResolvedValue(new Response("<testsuite/>"));
    await expect(gcsGetText("a/junit.xml")).resolves.toBe("<testsuite/>");
  });

  it("returns the raw bytes of a binary object", async () => {
    fetchMock.mockResolvedValue(
      stubResponse({ body: new Uint8Array([1, 2, 3]).buffer }),
    );
    await expect(gcsGetBuffer("a/b.png")).resolves.toStrictEqual(
      new Uint8Array([1, 2, 3]),
    );
  });
});
