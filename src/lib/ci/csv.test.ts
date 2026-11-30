import { describe, expect, it } from "vitest";
import type { SuiteStat } from "@/lib/ci/types";
import { analysis, jobRef, suiteStat } from "@/testing/fixtures";
import { generateCsv } from "./csv";
import { dptoolsUrl } from "./links";

const HEADER =
  "Suite,Branch(es),Unhealthy %,Failure %,Flake %,Status,Runs,Failed,Flaked,Distinct PRs,Total PRs,Dptools URL";

function csvFor(...suites: SuiteStat[]): string {
  return generateCsv(analysis({ suites }));
}

function rowFor(...suites: SuiteStat[]): string {
  return csvFor(...suites).split("\n")[1];
}

/** The leading `prefix.length` characters of `value`, for prefix assertions. */
function lead(value: string, prefix: string): string {
  return value.slice(0, prefix.length);
}

describe("the exported CSV document", () => {
  it("opens with the fixed header row", () => {
    expect(csvFor(suiteStat()).split("\n")[0]).toBe(HEADER);
  });

  it("writes one row per suite and nothing else", () => {
    const lines = csvFor(
      suiteStat({ name: "a.spec.ts" }),
      suiteStat({ name: "b.spec.ts" }),
      suiteStat({ name: "c.spec.ts" }),
    ).split("\n");
    expect(lines).toHaveLength(4);
    expect(lines.slice(1).map((line) => line.split(",")[0])).toStrictEqual([
      "a.spec.ts",
      "b.spec.ts",
      "c.spec.ts",
    ]);
  });

  it("holds the header alone when no suite is visible", () => {
    expect(csvFor()).toBe(HEADER);
  });

  it("writes every counter and the dptools link for a suite", () => {
    const suite = suiteStat({
      appearedIn: 20,
      distinctPRs: 7,
      failedIn: 5,
      flakedIn: 3,
      name: "console/crud/other-routes.spec.ts",
      totalPRs: 11,
    });
    expect(rowFor(suite)).toBe(
      [
        "console/crud/other-routes.spec.ts",
        "main",
        "40",
        "25",
        "15",
        "High",
        "20",
        "5",
        "3",
        "7",
        "11",
        dptoolsUrl({
          jobName: jobRef().name,
          searchTerm: "console/crud/other-routes.spec.ts",
          windowDays: 14,
        }),
      ].join(","),
    );
  });
});

describe("branch names in the exported rows", () => {
  it("leaves main alone and strips the release- prefix", () => {
    const row = rowFor(suiteStat({ branches: ["main", "release-5.1"] }));
    expect(row.split('"')[1]).toBe("main, 5.1");
  });

  it("abbreviates a single release branch without quoting", () => {
    expect(rowFor(suiteStat({ branches: ["release-4.21"] }))).toContain(
      ",4.21,",
    );
  });
});

describe("rate rounding and the status bucket it feeds", () => {
  it.each([
    { expected: "Healthy", percent: "0", rate: 0 },
    { expected: "Healthy", percent: "0", rate: 0.004 },
    { expected: "Low flakiness", percent: "1", rate: 0.005 },
    { expected: "Low flakiness", percent: "10", rate: 0.1 },
    { expected: "Moderate", percent: "11", rate: 0.105 },
    { expected: "Moderate", percent: "25", rate: 0.25 },
    { expected: "High", percent: "26", rate: 0.255 },
    { expected: "High", percent: "50", rate: 0.5 },
    { expected: "Critical", percent: "51", rate: 0.505 },
    { expected: "Critical", percent: "100", rate: 1 },
  ])(
    "renders an unhealthy rate of $rate as $percent% / $expected",
    ({ expected, percent, rate }) => {
      const cells = rowFor(suiteStat({ unhealthyRate: rate })).split(",");
      expect(cells[2]).toBe(percent);
      expect(cells[5]).toBe(expected);
    },
  );

  it("rounds the failure and flake rates independently", () => {
    const cells = rowFor(
      suiteStat({ failureRate: 1 / 3, flakeRate: 2 / 3, unhealthyRate: 0 }),
    ).split(",");
    expect(cells[3]).toBe("33");
    expect(cells[4]).toBe("67");
  });
});

describe("values that would otherwise break the file", () => {
  it("quotes a suite name containing a comma", () => {
    const expected = '"crud, routes.spec.ts",';
    const row = rowFor(suiteStat({ name: "crud, routes.spec.ts" }));
    expect(lead(row, expected)).toBe(expected);
  });

  it("doubles an embedded quote and wraps the cell", () => {
    const expected = '"the ""add"" page.spec.ts",';
    const row = rowFor(suiteStat({ name: 'the "add" page.spec.ts' }));
    expect(lead(row, expected)).toBe(expected);
  });

  it("quotes a cell holding a newline", () => {
    expect(csvFor(suiteStat({ name: "first\nsecond.spec.ts" }))).toContain(
      '"first\nsecond.spec.ts",',
    );
  });

  it("quotes a cell holding a carriage return", () => {
    expect(csvFor(suiteStat({ name: "first\rsecond.spec.ts" }))).toContain(
      '"first\rsecond.spec.ts",',
    );
  });
});

describe("spreadsheet formula injection through suite names", () => {
  it.each(["=", "+", "-", "@", "\t"])(
    "escapes a name opening with %j",
    (first) => {
      const name = `${first}cmd|'/C calc'!A0`;
      const expected = `'${name},`;
      const row = rowFor(suiteStat({ name }));
      expect(lead(row, expected)).toBe(expected);
    },
  );

  it("escapes and quotes a name opening with a carriage return", () => {
    expect(csvFor(suiteStat({ name: "\rcmd" }))).toContain('"\'\rcmd",');
  });

  it("leaves an ordinary name unescaped", () => {
    const expected = "console/crud.spec.ts,";
    const row = rowFor(suiteStat({ name: "console/crud.spec.ts" }));
    expect(lead(row, expected)).toBe(expected);
  });
});

describe("cells that are absent or not a scalar", () => {
  it("writes an empty cell for null and undefined and JSON for an object", () => {
    const row = rowFor(
      suiteStat({
        failedIn: undefined as unknown as number,
        flakedIn: { runs: 2 } as unknown as number,
        flakeRate: 0,
        failureRate: 0,
        name: null as unknown as string,
        unhealthyRate: 0,
      }),
    );
    const expected = ",main,0,0,0,Healthy,10,,";
    expect(lead(row, expected)).toBe(expected);
    expect(row).toContain('"{""runs"":2}"');
  });
});
