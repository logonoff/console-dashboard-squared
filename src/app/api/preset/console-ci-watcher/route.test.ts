import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "./route";

const { bulkPromptGET } = vi.hoisted(() => ({ bulkPromptGET: vi.fn() }));
vi.mock("@/app/api/bulk-prompt/route", () => ({ GET: bulkPromptGET }));

const PROMPT = `# OCPBUGS bulk triage — openshift/console CI watcher

Original prompt body.
`;

const IMAGE_PATH =
  "/api/crp-timings/graph?view=trend&days=7&metric=sum&hideWithoutTimings=1&job=pull-ci-openshift-console-main-e2e-gcp-console";

function presetRequest(headers: Record<string, string> = {}): Request {
  return new Request("http://localhost:3000/api/preset/console-ci-watcher", {
    headers,
  });
}

function okResponse(): Response {
  return new Response(PROMPT, {
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      "Content-Disposition":
        'inline; filename="bulk-triage-e2e-gcp-console-7d.md"',
    },
  });
}

beforeEach(() => {
  bulkPromptGET.mockReset();
  bulkPromptGET.mockResolvedValue(okResponse());
});

describe("console-ci-watcher preset", () => {
  it("delegates to the bulk-prompt route with fixed console parameters", async () => {
    await GET(presetRequest());
    expect(bulkPromptGET).toHaveBeenCalledTimes(1);
    const forwarded = bulkPromptGET.mock.calls[0][0] as Request;
    const forwardedUrl = new URL(forwarded.url);
    expect(forwardedUrl.pathname).toBe("/api/bulk-prompt");
    expect(forwardedUrl.searchParams.get("repo")).toBe("openshift/console");
    expect(forwardedUrl.searchParams.get("days")).toBe("7");
    expect(forwardedUrl.searchParams.get("suffix")).toBe("e2e-gcp-console");
  });

  it("appends an image-embed instruction using the Host header origin", async () => {
    const res = await GET(presetRequest({ Host: "ci.example.com" }));
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text.startsWith(PROMPT)).toBe(true);
    expect(text).toContain("![CRP timing trend");
    expect(text).toContain(`https://ci.example.com${IMAGE_PATH}`);
  });

  it("prefers x-forwarded-host and x-forwarded-proto over Host", async () => {
    const res = await GET(
      presetRequest({
        Host: "internal:3000",
        "x-forwarded-host": "public.example.org, proxy.example.org",
        "x-forwarded-proto": "https",
      }),
    );
    const text = await res.text();
    expect(text).toContain(`https://public.example.org${IMAGE_PATH}`);
  });

  it("uses the first value of a chained x-forwarded-proto list", async () => {
    const res = await GET(
      presetRequest({
        Host: "ci.example.com",
        "x-forwarded-proto": "http, https",
      }),
    );
    const text = await res.text();
    expect(text).toContain(`http://ci.example.com${IMAGE_PATH}`);
  });

  it("defaults local hosts to http when no proxy scheme header is present", async () => {
    const res = await GET(presetRequest({ Host: "localhost:3000" }));
    const text = await res.text();
    expect(text).toContain(`http://localhost:3000${IMAGE_PATH}`);
  });

  it("keeps the markdown response headers", async () => {
    const res = await GET(presetRequest({ Host: "ci.example.com" }));
    expect(res.headers.get("Content-Type")).toBe(
      "text/markdown; charset=utf-8",
    );
    expect(res.headers.get("Content-Disposition")).toContain(
      "bulk-triage-e2e-gcp-console-7d.md",
    );
  });

  it("passes bulk-prompt error responses through unchanged", async () => {
    bulkPromptGET.mockResolvedValue(
      Response.json(
        { error: "No jobs found with suffix: e2e-gcp-console" },
        { status: 404 },
      ),
    );
    const res = await GET(presetRequest({ Host: "ci.example.com" }));
    expect(res.status).toBe(404);
    const text = await res.text();
    expect(text).not.toContain("CRP timing trend image");
  });
});
