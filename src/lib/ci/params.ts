/**
 * Query-parameter and environment validation shared by the API route handlers.
 *
 * Every numeric input is rejected rather than coerced: `Number("abc")` is NaN
 * and NaN survives `Math.max`/`Math.min`, so a clamp alone lets a bad value
 * reach `new Date(...).toISOString()` (which throws) after the handler has
 * already spent dozens of upstream requests on a window that matches nothing.
 */

/** An error carrying the HTTP status a route handler should answer with. */
export class HttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

/** Status for a thrown value: an HttpError's own status, else 502. */
export function errorStatus(err: unknown): number {
  return err instanceof HttpError ? err.status : 502;
}

/** Message for a thrown value. */
export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** JSON error response for a thrown value. */
export function errorResponse(err: unknown): Response {
  return Response.json(
    { error: errorMessage(err) },
    { status: errorStatus(err) },
  );
}

/**
 * A digits-only integer parameter within [min, max].
 * An absent parameter yields `fallback`; anything else throws HttpError 400.
 */
export function integerParam(
  params: URLSearchParams,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = params.get(name);
  if (raw === null) {
    return fallback;
  }
  if (!/^\d+$/.test(raw) || Number(raw) < min || Number(raw) > max) {
    throw new HttpError(
      `${name} must be an integer between ${min} and ${max}`,
      400,
    );
  }
  return Number(raw);
}

/** A `0`/`1`/`false`/`true` parameter; absent means false. Anything else throws 400. */
export function booleanParam(params: URLSearchParams, name: string): boolean {
  const value = params.get(name);
  if (value === null || value === "0" || value === "false") {
    return false;
  }
  if (value === "1" || value === "true") {
    return true;
  }
  throw new HttpError(`${name} must be 0, 1, false, or true`, 400);
}

/**
 * A positive-integer environment override. An unset, blank, or non-numeric
 * value falls back — `Number("")` is 0, which would silently configure a pool
 * with no workers or a batch cap that rejects every request.
 */
export function positiveIntEnv(
  raw: string | undefined,
  fallback: number,
): number {
  const value = Number(raw);
  return raw !== undefined &&
    raw.trim() !== "" &&
    Number.isInteger(value) &&
    value > 0
    ? value
    : fallback;
}
