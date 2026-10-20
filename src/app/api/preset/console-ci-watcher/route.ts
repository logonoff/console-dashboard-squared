import { GET as bulkPromptGET } from "@/app/api/bulk-prompt/route";

export const maxDuration = 60;

/** CRP timing trend image for the console main e2e job (same 7-day window). */
const CRP_TREND_IMAGE_PATH =
  "/api/crp-timings/graph?view=trend&days=7&metric=sum&hideWithoutTimings=1&job=pull-ci-openshift-console-main-e2e-gcp-console";

const LOCAL_HOST_RE = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

/**
 * Public origin of this deployment, read from the incoming request's HTTP
 * headers: proxy headers (`x-forwarded-host` / `x-forwarded-proto`) win, the
 * plain `Host` header is the fallback, and local hosts default to http.
 */
function requestOrigin(req: Request): string {
  const host =
    req.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ||
    req.headers.get("host") ||
    new URL(req.url).host;
  const proto =
    req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() ||
    (LOCAL_HOST_RE.test(host) ? "http" : "https");
  return `${proto}://${host}`;
}

/** GET /api/preset/console-ci-watcher — Console CI triage for the last 7 days.
 * Applies the default dashboard filters (low-sample & healthy suites and
 * ci-operator step results hidden). */
export async function GET(req: Request) {
  const url = new URL(
    "/api/bulk-prompt?repo=openshift%2Fconsole&days=7&suffix=e2e-gcp-console",
    req.url,
  );

  const res = await bulkPromptGET(new Request(url, req));
  if (!res.ok) return res;

  const prompt = await res.text();
  const imageUrl = `${requestOrigin(req)}${CRP_TREND_IMAGE_PATH}`;
  const withImageInstruction = `${prompt}
---

## CRP timing trend image

If you are running in the context of a chatbot that can embed images in
messages, embed the CRP timing trend chart below in your response — for
example, include the markdown image as-is when you present the final report:

![CRP timing trend — pull-ci-openshift-console-main-e2e-gcp-console, last 7 days](${imageUrl})

If your environment cannot embed images, skip this silently — do not
substitute a plain link, and do not download or describe the image.
`;

  const headers = new Headers(res.headers);
  headers.delete("Content-Length");
  return new Response(withImageInstruction, { headers });
}
