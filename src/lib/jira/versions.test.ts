import { describe, expect, it } from "vitest";
import { jiraVersionVariants, UNRESOLVED_VERSION } from "./versions";

describe("JQL affectedVersion variants", () => {
  it("strips the patch segment of a trunk version", () => {
    expect(jiraVersionVariants("5.1.0")).toStrictEqual({
      version: "5.1.0",
      short: "5.1",
      z: "5.1.z",
    });
  });

  it("never appends a second z to a z-stream version", () => {
    expect(jiraVersionVariants("5.0.z")).toStrictEqual({
      version: "5.0.z",
      short: "5.0",
      z: "5.0.z",
    });
  });

  it.each([null, ""])(
    "uses the placeholder in all three slots for %j",
    (version) => {
      expect(jiraVersionVariants(version)).toStrictEqual({
        version: UNRESOLVED_VERSION,
        short: UNRESOLVED_VERSION,
        z: UNRESOLVED_VERSION,
      });
    },
  );

  it("accepts a caller-supplied placeholder", () => {
    expect(jiraVersionVariants(null, "⚠️")).toStrictEqual({
      version: "⚠️",
      short: "⚠️",
      z: "⚠️",
    });
  });
});
