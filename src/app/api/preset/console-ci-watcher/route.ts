import { GET as bulkPromptGET } from "@/app/api/bulk-prompt/route";

export const maxDuration = 60;

/** GET /api/preset/console-ci-watcher — Console CI triage for the last 7 days. */
export function GET(req: Request) {
  const url = new URL(
    "/api/bulk-prompt?repo=openshift%2Fconsole&days=7&suffix=e2e-gcp-console",
    req.url,
  );

  return bulkPromptGET(new Request(url, req));
}
