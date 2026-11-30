/**
 * Google OAuth2 access tokens for GCS.
 *
 * Optional. `test-platform-results-public` is normally public, and callers treat a
 * missing token as "send it anonymously".
 *
 * When the bucket does demand credentials it asks for
 * `www-authenticate: Bearer realm="https://accounts.google.com/"`. An API key
 * cannot satisfy that — it identifies a project for quota but leaves the caller
 * anonymous to IAM — so a bearer token is the only option. The token must also
 * carry a binding on the bucket; authenticating without one yields 403.
 *
 * Two sources, in order:
 *   1. GOOGLE_ACCESS_TOKEN  — a pre-minted token (containers, CI, Vercel)
 *   2. `gcloud auth print-access-token` — local development
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";

// oxlint-disable-next-line typescript/strict-void-return -- promisify's callback-style overload types confuse the void check
const execFileAsync = promisify(execFile);

const GCLOUD_TIMEOUT_MS = 10_000;
/** gcloud tokens last ~1 h; re-mint well before that. */
const TOKEN_TTL_MS = 45 * 60 * 1000;
/**
 * How long a failed mint is remembered. Without it every GCS request forks a
 * `gcloud` subprocess with a 10 s timeout — ~150 of them for one /api/analyze
 * batch — for a bucket that is public and needs no token at all.
 */
const MINT_FAILURE_BACKOFF_MS = 60_000;

interface CachedToken {
  token: string;
  expiresAtMs: number;
}

let cached: CachedToken | null = null;
let inFlight: Promise<string | null> | null = null;
let gcloudUnavailable = false;
let retryMintAfterMs = 0;
let envTokenRejected = false;

async function mintFromGcloud(): Promise<string | null> {
  if (gcloudUnavailable) {
    return null;
  }
  try {
    const { stdout } = await execFileAsync(
      "gcloud",
      ["auth", "print-access-token"],
      {
        timeout: GCLOUD_TIMEOUT_MS,
      },
    );
    const token = stdout.trim();
    return token.length > 0 ? token : null;
  } catch (err) {
    // ENOENT means gcloud is not installed — stop retrying it every request.
    // Any other failure (no active account, exit 1) backs off for a while:
    // err.code is the exit status there, not "ENOENT".
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      gcloudUnavailable = true;
    } else {
      retryMintAfterMs = Date.now() + MINT_FAILURE_BACKOFF_MS;
    }
    return null;
  }
}

/**
 * Returns a bearer token, or null when no credential source is configured.
 * Callers treat null as "attempt anonymously" so the failure surfaces as a
 * GCS 401 with actionable text rather than an opaque startup error.
 */
export async function getGoogleAccessToken(): Promise<string | null> {
  const fromEnv = process.env.GOOGLE_ACCESS_TOKEN?.trim();
  if (fromEnv && !envTokenRejected) {
    return fromEnv;
  }

  if (cached && Date.now() < cached.expiresAtMs) {
    return cached.token;
  }
  if (Date.now() < retryMintAfterMs) {
    return null;
  }
  if (inFlight) {
    return inFlight;
  }

  inFlight = (async () => {
    const token = await mintFromGcloud();
    cached = token ? { token, expiresAtMs: Date.now() + TOKEN_TTL_MS } : null;
    if (token) {
      retryMintAfterMs = 0;
    }
    return token;
  })().finally(() => {
    inFlight = null;
  });

  return inFlight;
}

/**
 * Drop the rejected token so the next call re-mints. Used after a 401.
 *
 * A GOOGLE_ACCESS_TOKEN cannot be re-minted, so it is marked rejected instead:
 * re-sending it would spend the remaining retries on the identical 401.
 */
export function invalidateGoogleAccessToken(): void {
  if (cached) {
    cached = null;
  } else if (process.env.GOOGLE_ACCESS_TOKEN?.trim()) {
    envTokenRejected = true;
  }
  retryMintAfterMs = 0;
}

/** Reset every cached credential decision. Test-only. */
export function resetGoogleAuthState(): void {
  cached = null;
  inFlight = null;
  gcloudUnavailable = false;
  retryMintAfterMs = 0;
  envTokenRejected = false;
}
