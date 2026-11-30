// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { downloadCsv } from "./csv";

const createObjectURL = vi.fn<(blob: Blob) => string>(
  () => "blob:csv-under-test",
);
const revokeObjectURL = vi.fn<(url: string) => void>();
const anchor = { click: vi.fn<() => void>(), download: "", href: "" };
const createdTags: string[] = [];

beforeEach(() => {
  vi.clearAllMocks();
  createdTags.length = 0;
  anchor.download = "";
  anchor.href = "";
  vi.stubGlobal("URL", { createObjectURL, revokeObjectURL });
  vi.spyOn(document, "createElement").mockImplementation((tag: string) => {
    createdTags.push(tag);
    return anchor as unknown as HTMLAnchorElement;
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("triggering the browser download of a generated CSV", () => {
  it("clicks a named anchor pointing at a text/csv blob", async () => {
    downloadCsv("Suite,Runs\na.spec.ts,4", "ci-watcher.csv");

    expect(createdTags).toStrictEqual(["a"]);
    expect(anchor.href).toBe("blob:csv-under-test");
    expect(anchor.download).toBe("ci-watcher.csv");
    expect(anchor.click).toHaveBeenCalledTimes(1);

    expect(createObjectURL).toHaveBeenCalledTimes(1);
    const [[blob]] = createObjectURL.mock.calls;
    expect(blob.type).toBe("text/csv;charset=utf-8;");
    await expect(blob.text()).resolves.toBe("Suite,Runs\na.spec.ts,4");
  });

  it("revokes the object URL it created", () => {
    downloadCsv("Suite", "empty.csv");
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:csv-under-test");
  });
});
