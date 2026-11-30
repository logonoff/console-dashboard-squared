import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkCrpTimingAvailability } from "./crpTimingAvailability";
import { hasCrpTimingData } from "./crpTimings";
import type { Build, CrpTimingResult } from "./types";

const fetchMock = vi.fn<typeof fetch>();
const signal = () => new AbortController().signal;
const build = (suffix = "e2e-gcp-console", index = 0): Build => ({
  id: `21100038934075842${String(index).padStart(2, "0")}`,
  jobName: `pull-ci-openshift-console-main-${suffix}`,
  result: "SUCCESS",
  startedIso: "2026-10-13T15:00:00Z",
  startedMs: index,
  durationMs: 1,
  prNumber: 17_379,
  prTitle: null,
  prAuthor: null,
  baseRef: "main",
  objectPrefix: "unused-by-client-probe",
  spyglassUrl: "",
});
const timings: CrpTimingResult = {
  buildId: build().id,
  status: "analyzed",
  attempts: [
    {
      retry: 1,
      sourcePath: "example",
      loads: [[{ name: "sum", duration: 0 }]],
    },
  ],
};
const absent: CrpTimingResult = {
  buildId: build().id,
  status: "no-artifact",
  attempts: [],
};

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(Response.json({ results: [absent] }));
});
afterEach(() => vi.unstubAllGlobals());

describe("CRP timing availability", () => {
  it.each(["frontend", "analyze"])(
    "keeps %s hidden when its runs have no timing data",
    async (job) => {
      await expect(
        checkCrpTimingAvailability([build(job)], signal()),
      ).resolves.toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it("uses recorded data rather than job names to establish availability", async () => {
    fetchMock.mockResolvedValue(Response.json({ results: [timings] }));
    await expect(
      checkCrpTimingAvailability([build("renamed-playwright-job")], signal()),
    ).resolves.toBe(true);
    expect(hasCrpTimingData([timings])).toBe(true);
    expect(
      hasCrpTimingData([
        {
          ...timings,
          attempts: [{ retry: 0, sourcePath: "empty", loads: [[]] }],
        },
      ]),
    ).toBe(false);
  });

  it("does not probe pending, aborted, or errored runs", async () => {
    await expect(
      checkCrpTimingAvailability(
        ["PENDING", "ABORTED", "ERROR"].map((result) => ({
          ...build(),
          result: result as Build["result"],
        })),
        signal(),
      ),
    ).resolves.toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("checks newest runs first and stops after a batch confirms data", async () => {
    fetchMock.mockResolvedValue(Response.json({ results: [timings] }));
    await expect(
      checkCrpTimingAvailability(
        Array.from({ length: 20 }, (_, i) => build(undefined, i)),
        signal(),
        true,
      ),
    ).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = fetchMock.mock.calls[0][1]?.body;
    const request = JSON.parse(typeof body === "string" ? body : "{}") as {
      builds: { startedMs: number }[];
      force?: boolean;
    };
    expect(request.builds).toHaveLength(8);
    expect(request.builds[0].startedMs).toBe(19);
    expect(request.force).toBe(true);
  });

  it("finds data in an older run when the newest batch has no artifact", async () => {
    fetchMock
      .mockResolvedValueOnce(Response.json({ results: [absent] }))
      .mockResolvedValueOnce(Response.json({ results: [timings] }));
    await expect(
      checkCrpTimingAvailability(
        Array.from({ length: 9 }, (_, i) => build(undefined, i)),
        signal(),
      ),
    ).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("keeps branch jobs separate and accepts data even if another branch fails", async () => {
    fetchMock
      .mockResolvedValueOnce(
        Response.json({ error: "unavailable" }, { status: 502 }),
      )
      .mockResolvedValueOnce(Response.json({ results: [timings] }));
    await expect(
      checkCrpTimingAvailability(
        [
          build(),
          {
            ...build(),
            jobName: "pull-ci-openshift-console-release-5.1-e2e-gcp-console",
          },
        ],
        signal(),
      ),
    ).resolves.toBe(true);
    const jobs = fetchMock.mock.calls.map(([, init]) => {
      const body = init?.body;
      const parsed = JSON.parse(typeof body === "string" ? body : "{}") as {
        job: string;
      };
      return parsed.job;
    });
    expect(new Set(jobs).size).toBe(2);
  });

  it("probes nothing when the signal is aborted before the first batch", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      checkCrpTimingAvailability([build()], controller.signal),
    ).resolves.toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not treat aborted responses as evidence of available data", async () => {
    const controller = new AbortController();
    fetchMock.mockImplementation(() => {
      controller.abort();
      return Promise.resolve(Response.json({ results: [timings] }));
    });
    await expect(
      checkCrpTimingAvailability(
        Array.from({ length: 20 }, (_, i) => build(undefined, i)),
        controller.signal,
      ),
    ).resolves.toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
