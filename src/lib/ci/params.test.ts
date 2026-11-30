import { describe, expect, it } from "vitest";
import {
  booleanParam,
  errorMessage,
  errorResponse,
  errorStatus,
  HttpError,
  integerParam,
  positiveIntEnv,
} from "./params";

const query = (search: string) => new URLSearchParams(search);

function thrownBy(fn: () => unknown): unknown {
  try {
    fn();
  } catch (err) {
    return err;
  }
  return null;
}

describe("the error type carrying an HTTP status", () => {
  it("is an Error with its own name and status", () => {
    const err = new HttpError("job is unknown", 400);
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe("HttpError");
    expect(err.message).toBe("job is unknown");
    expect(err.status).toBe(400);
  });
});

describe("classifying a thrown value for a route handler", () => {
  it("answers with an HttpError's own status", () => {
    expect(errorStatus(new HttpError("gone", 404))).toBe(404);
  });

  it("answers 502 for an upstream failure that carries no status", () => {
    expect(errorStatus(new Error("socket hang up"))).toBe(502);
    expect(errorStatus("socket hang up")).toBe(502);
  });

  it("reads the message off an Error and stringifies anything else", () => {
    expect(errorMessage(new HttpError("gone", 404))).toBe("gone");
    expect(errorMessage(new Error("socket hang up"))).toBe("socket hang up");
    expect(errorMessage("socket hang up")).toBe("socket hang up");
    expect(errorMessage(null)).toBe("null");
    expect(errorMessage(503)).toBe("503");
  });
});

describe("the JSON response built from a thrown value", () => {
  it("uses the status and message of an HttpError", async () => {
    const res = errorResponse(new HttpError("days must be an integer", 400));
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toStrictEqual({
      error: "days must be an integer",
    });
  });

  it("falls back to 502 for a plain Error", async () => {
    const res = errorResponse(new Error("GCS: HTTP 503"));
    expect(res.status).toBe(502);
    await expect(res.json()).resolves.toStrictEqual({
      error: "GCS: HTTP 503",
    });
  });

  it("falls back to 502 for a value that is not an Error", async () => {
    const res = errorResponse("boom");
    expect(res.status).toBe(502);
    await expect(res.json()).resolves.toStrictEqual({ error: "boom" });
  });
});

describe("digits-only integer query parameters", () => {
  it("returns the fallback when the parameter is absent", () => {
    expect(integerParam(query("job=x"), "days", 14, 1, 90)).toBe(14);
  });

  it("returns a value inside the range, bounds included", () => {
    expect(integerParam(query("days=30"), "days", 14, 1, 90)).toBe(30);
    expect(integerParam(query("days=1"), "days", 14, 1, 90)).toBe(1);
    expect(integerParam(query("days=90"), "days", 14, 1, 90)).toBe(90);
  });

  it.each([
    { label: "non-numeric", raw: "abc" },
    { label: "empty", raw: "" },
    { label: "negative", raw: "-5" },
    { label: "fractional", raw: "1.5" },
    { label: "leading whitespace", raw: "%2030" },
    { label: "below the minimum", raw: "0" },
    { label: "above the maximum", raw: "91" },
  ])("rejects a $label value with HTTP 400", ({ raw }) => {
    const call = () => integerParam(query(`days=${raw}`), "days", 14, 1, 90);
    expect(call).toThrow(HttpError);
    expect(call).toThrow("days must be an integer between 1 and 90");
    expect(errorStatus(thrownBy(call))).toBe(400);
  });
});

const call = () => booleanParam(query("force=yes"), "force");

describe("boolean query parameters", () => {
  it.each([
    { expected: false, label: "absent", search: "job=x" },
    { expected: false, label: "zero", search: "force=0" },
    { expected: false, label: "false", search: "force=false" },
    { expected: true, label: "one", search: "force=1" },
    { expected: true, label: "true", search: "force=true" },
  ])("reads $label as $expected", ({ expected, search }) => {
    expect(booleanParam(query(search), "force")).toBe(expected);
  });

  it("rejects any other spelling with HTTP 400", () => {
    expect(call).toThrow(HttpError);
    expect(call).toThrow("force must be 0, 1, false, or true");
    expect(errorStatus(thrownBy(call))).toBe(400);
  });
});

describe("positive-integer environment overrides", () => {
  it.each([
    { label: "unset", raw: undefined },
    { label: "empty", raw: "" },
    { label: "blank", raw: "  " },
    { label: "zero", raw: "0" },
    { label: "negative", raw: "-1" },
    { label: "non-numeric", raw: "abc" },
    { label: "fractional", raw: "1.5" },
  ])("falls back for a $label value", ({ raw }) => {
    expect(positiveIntEnv(raw, 6)).toBe(6);
  });

  it("uses a positive integer as given", () => {
    expect(positiveIntEnv("12", 6)).toBe(12);
  });
});
