import { describe, expect, it } from "vitest";
import { hourBucket, keys, TTL } from "./keys";

describe("cache key builders", () => {
  it("prefixes every key with its namespace and schema version", () => {
    expect(keys.catalog("openshift/console")).toBe(
      "catalog:v1:openshift/console",
    );
    expect(keys.jobLastRun("periodic-ci-e2e-gcp-console")).toBe(
      "joblastrun:v1:periodic-ci-e2e-gcp-console",
    );
    expect(keys.runs("e2e-gcp-console", 14, 476_000)).toBe(
      "runs:v1:e2e-gcp-console:14:476000",
    );
    expect(keys.graphRuns("e2e-gcp-console", 7, 476_000)).toBe(
      "graphruns:v1:e2e-gcp-console:7:476000",
    );
    expect(keys.junitPaths("2097707370711879680")).toBe(
      "junitpaths:v1:2097707370711879680",
    );
    expect(keys.crpTimings("2097707370711879680")).toBe(
      "crptimings:v1:2097707370711879680",
    );
    expect(keys.devVersion("openshift/console")).toBe(
      "devversion:v1:openshift/console",
    );
  });

  it("stamps run results with v3 so v1 and v2 entries are ignored", () => {
    expect(keys.runResult("2097707370711879680")).toBe(
      "runresult:v3:2097707370711879680",
    );
  });

  it("keeps the namespace in the first colon-separated segment", () => {
    const built = [
      keys.catalog("openshift/console"),
      keys.jobLastRun("job"),
      keys.runs("job", 14, 1),
      keys.graphRuns("job", 14, 1),
      keys.junitPaths("1"),
      keys.runResult("1"),
      keys.crpTimings("1"),
      keys.devVersion("openshift/console"),
    ];
    const namespaces = built.map((key) => key.split(":")[0]);

    expect(namespaces).toStrictEqual([
      "catalog",
      "joblastrun",
      "runs",
      "graphruns",
      "junitpaths",
      "runresult",
      "crptimings",
      "devversion",
    ]);
  });

  it("keeps build ids as strings so 19-digit prow ids survive", () => {
    const buildId = "2097707370711879680";

    expect(keys.runResult(buildId)).toContain(buildId);
    expect(keys.junitPaths(buildId)).toContain(buildId);
  });
});

describe("TTL policy constants", () => {
  it("expresses every window in milliseconds", () => {
    expect(TTL.CATALOG).toBe(21_600_000);
    expect(TTL.JOB_LAST_RUN).toBe(3_600_000);
    expect(TTL.RUNS).toBe(120_000);
    expect(TTL.DEV_VERSION).toBe(43_200_000);
  });

  it("marks terminal build data as immutable rather than long-lived", () => {
    expect(TTL.IMMUTABLE).toBe("immutable");
  });
});

describe("hour bucket quantisation", () => {
  it("maps every timestamp inside one hour to the same bucket", () => {
    expect(hourBucket(3_600_000)).toBe(1);
    expect(hourBucket(5_400_000)).toBe(1);
    expect(hourBucket(7_199_999)).toBe(1);
    expect(hourBucket(7_200_000)).toBe(2);
  });

  it("buckets the epoch itself to zero", () => {
    expect(hourBucket(0)).toBe(0);
  });

  it("floors fractional milliseconds instead of rounding them", () => {
    expect(hourBucket(3_600_000.5)).toBe(1);
    expect(hourBucket(3_599_999.9)).toBe(0);
  });

  it("floors towards negative infinity for pre-epoch timestamps", () => {
    expect(hourBucket(-1)).toBe(-1);
    expect(hourBucket(-3_600_000)).toBe(-1);
    expect(hourBucket(-3_600_001)).toBe(-2);
  });
});
