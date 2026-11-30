import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "./route";

const { bulkPromptGET } = vi.hoisted(() => ({
  bulkPromptGET: vi.fn<(req: Request) => Promise<Response>>(),
}));
const { crpGraphGET } = vi.hoisted(() => ({
  crpGraphGET: vi.fn<(req: Request) => Promise<Response>>(),
}));
vi.mock(import("@/app/api/bulk-prompt/route"), () => ({ GET: bulkPromptGET }));
vi.mock(import("@/app/api/crp-timings/graph/route"), () => ({
  GET: crpGraphGET,
}));

const PROMPT = `# OCPBUGS bulk triage — openshift/console CI watcher

Original prompt body.
`;

const SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="600"><path d="M0 0"/></svg>';

function presetRequest(): Request {
  return new Request("http://localhost:3000/api/preset/console-ci-watcher");
}

function okPromptResponse(): Response {
  return new Response(PROMPT, {
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      "Content-Disposition":
        'inline; filename="bulk-triage-e2e-gcp-console-7d.md"',
    },
  });
}

function svgResponse(): Response {
  return new Response(SVG, {
    headers: { "Content-Type": "image/svg+xml; charset=utf-8" },
  });
}

beforeEach(() => {
  bulkPromptGET.mockReset();
  bulkPromptGET.mockResolvedValue(okPromptResponse());
  crpGraphGET.mockReset();
  crpGraphGET.mockResolvedValue(svgResponse());
});

describe("console-ci-watcher preset", () => {
  it("delegates to the bulk-prompt route with fixed console parameters", async () => {
    await GET(presetRequest());
    expect(bulkPromptGET).toHaveBeenCalledTimes(1);
    // oxlint-disable-next-line eslint/prefer-destructuring -- destructuring the hoisted mock's calls tuple breaks tsrs type resolution
    const forwarded = bulkPromptGET.mock.calls[0][0];
    const forwardedUrl = new URL(forwarded.url);
    expect(forwardedUrl.pathname).toBe("/api/bulk-prompt");
    expect(forwardedUrl.searchParams.get("repo")).toBe("openshift/console");
    expect(forwardedUrl.searchParams.get("days")).toBe("7");
    expect(forwardedUrl.searchParams.get("suffix")).toBe("e2e-gcp-console");
  });

  it("fetches the trend chart from the graph route", async () => {
    await GET(presetRequest());
    expect(crpGraphGET).toHaveBeenCalledTimes(1);
    // oxlint-disable-next-line eslint/prefer-destructuring -- destructuring the hoisted mock's calls tuple breaks tsrs type resolution
    const graphReq = crpGraphGET.mock.calls[0][0];
    const graphUrl = new URL(graphReq.url);
    expect(graphUrl.pathname).toBe("/api/crp-timings/graph");
    expect(graphUrl.searchParams.get("view")).toBe("trend");
    expect(graphUrl.searchParams.get("days")).toBe("7");
    expect(graphUrl.searchParams.get("metric")).toBe("sum");
    expect(graphUrl.searchParams.get("hideWithoutTimings")).toBe("1");
    expect(graphUrl.searchParams.get("job")).toBe(
      "pull-ci-openshift-console-main-e2e-gcp-console",
    );
  });

  it("inlines the SVG fragment with embed instructions", async () => {
    const res = await GET(presetRequest());
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text.startsWith(PROMPT)).toBe(true);
    expect(text).toContain("## CRP timing trend chart");
    expect(text).toContain("embed this SVG fragment");
    expect(text).toContain(`\`\`\`svg\n${SVG}\n\`\`\``);
    expect(text).not.toContain("![");
  });

  it("omits the chart section when the graph route fails", async () => {
    crpGraphGET.mockResolvedValue(
      Response.json({ error: "No timings found" }, { status: 404 }),
    );
    const res = await GET(presetRequest());
    expect(res.status).toBe(200);
    await expect(res.text()).resolves.toBe(PROMPT);
  });

  it("omits the chart section when the graph route throws", async () => {
    crpGraphGET.mockRejectedValue(new Error("echarts unavailable"));
    const res = await GET(presetRequest());
    expect(res.status).toBe(200);
    await expect(res.text()).resolves.toBe(PROMPT);
  });

  it("omits the chart section when the graph returns non-SVG", async () => {
    crpGraphGET.mockResolvedValue(okPromptResponse());
    const res = await GET(presetRequest());
    await expect(res.text()).resolves.toBe(PROMPT);
  });

  it("keeps the markdown response headers", async () => {
    const res = await GET(presetRequest());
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
    const res = await GET(presetRequest());
    expect(res.status).toBe(404);
    const text = await res.text();
    expect(text).not.toContain("CRP timing trend chart");
  });
});
