import { GET as bulkPromptGET } from "@/app/api/bulk-prompt/route";
import { GET as crpGraphGET } from "@/app/api/crp-timings/graph/route";

export const maxDuration = 60;

/** CRP timing trend chart for the console main e2e job (same 7-day window). */
const CRP_TREND_QUERY =
  "view=trend&days=7&metric=sum&hideWithoutTimings=1&job=pull-ci-openshift-console-main-e2e-gcp-console";

/** Fetch the trend chart SVG to inline in the prompt; null when unavailable. */
async function fetchTrendSvg(req: Request): Promise<string | null> {
  try {
    const url = new URL(`/api/crp-timings/graph?${CRP_TREND_QUERY}`, req.url);
    const res = await crpGraphGET(new Request(url, req));
    if (!res.ok) {
      return null;
    }
    const text = await res.text();
    const svg = text.trim();
    return svg.startsWith("<svg") ? svg : null;
  } catch {
    return null;
  }
}

/** GET /api/preset/console-ci-watcher — Console CI triage for the last 7 days.
 * Applies the default dashboard filters (low-sample & healthy suites and
 * ci-operator step results hidden). */
export async function GET(req: Request) {
  const url = new URL(
    "/api/bulk-prompt?repo=openshift%2Fconsole&days=7&suffix=e2e-gcp-console",
    req.url,
  );

  const [res, svg] = await Promise.all([
    bulkPromptGET(new Request(url, req)),
    fetchTrendSvg(req),
  ]);
  if (!res.ok) {
    return res;
  }

  const prompt = await res.text();
  const chartSection = svg
    ? `
---

## CRP timing trend chart

The fenced fragment below is a self-contained SVG chart of the CRP timing
trend for \`pull-ci-openshift-console-main-e2e-gcp-console\` over the last
7 days.

If you are running in the context of a chatbot that can embed images or
HTML fragments in messages, embed this SVG fragment in your response
unchanged — for example, as a rendered artifact or inline SVG when you
present the final report.

\`\`\`svg
${svg}
\`\`\`

If your environment cannot render SVG, skip this silently — do not
substitute a plain link, and do not describe or transcribe the chart.
`
    : "";

  const headers = new Headers(res.headers);
  headers.delete("Content-Length");
  return new Response(prompt + chartSection, { headers });
}
