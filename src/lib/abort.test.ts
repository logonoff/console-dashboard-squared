import { describe, expect, it } from "vitest";
import { flagSet, signalAborted } from "./abort";

describe("signal state read through a call", () => {
  it("reports an unaborted controller as not aborted", () => {
    expect(signalAborted(new AbortController().signal)).toBe(false);
  });

  it("observes an abort that happens after the first read", () => {
    const controller = new AbortController();
    expect(signalAborted(controller.signal)).toBe(false);
    controller.abort();
    expect(signalAborted(controller.signal)).toBe(true);
  });
});

describe("cancel flag read through a call", () => {
  it("observes a mutation made by another closure", () => {
    const ref = { current: false };
    expect(flagSet(ref)).toBe(false);
    const cancel = () => {
      ref.current = true;
    };
    cancel();
    expect(flagSet(ref)).toBe(true);
  });
});
