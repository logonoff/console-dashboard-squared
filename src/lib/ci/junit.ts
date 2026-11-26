/**
 * junit XML parser.
 *
 * Uses fast-xml-parser (v5, pure JS, zero native deps).
 *
 * Design follows the ci-search approach:
 *   - Accept root <testsuites> OR a bare <testsuite> (unwrapped)
 *   - Retry dedup: group by (suiteName, caseName, classname) preserving
 *     document order; final outcome = last attempt; flaked = FAIL→PASS
 *   - <error> counts as a failure (deliberate divergence from ci-search's
 *     Go struct which misroutes <error> to system-err)
 *   - Never trust header attributes — recount from elements
 */

import { XMLParser } from "fast-xml-parser";
import { isCiOperatorJunit } from "./artifacts";
import type {
  CaseOutcome,
  CaseResult,
  SuiteOrigin,
  SuiteResult,
} from "./types";

// ---------------------------------------------------------------------------
// fast-xml-parser config
// ---------------------------------------------------------------------------

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  parseAttributeValue: false, // keep strings; parse numbers ourselves
  parseTagValue: false,
  trimValues: true,
  cdataPropName: "#cdata",
  textNodeName: "#text",
  processEntities: true,
  allowBooleanAttributes: true,
  isArray: (name) =>
    [
      "testsuites",
      "testsuite",
      "testcase",
      "failure",
      "error",
      "skipped",
    ].includes(name),
});

// ---------------------------------------------------------------------------
// Raw XML shape helpers
// ---------------------------------------------------------------------------

type Cdata = string | { "#cdata"?: string };

function cdataText(v: Cdata | Cdata[] | null | undefined): string | null {
  if (v === undefined || v === null) {
    return null;
  }
  const arr = Array.isArray(v) ? v : [v];
  const parts = arr.map((item) =>
    typeof item === "string" ? item : (item["#cdata"] ?? ""),
  );
  return parts.join("").trim() || null;
}

function attr(obj: Record<string, unknown>, name: string): string {
  const v = obj[`@_${name}`];
  return typeof v === "string" ? v : "";
}

// ---------------------------------------------------------------------------
// Message normalisation
// ---------------------------------------------------------------------------

// oxlint-disable-next-line eslint/no-control-regex -- stripping ANSI control codes
const ANSI_RE = /\u001B\[[0-9;]*m/g;

function normaliseMessage(raw: string | null): string | null {
  if (!raw) {
    return null;
  }
  return (
    raw
      .replaceAll(ANSI_RE, "")
      .replaceAll("\r\n", "\n")
      .replaceAll(/\n{3,}/g, "\n\n")
      .trim()
      .slice(0, 300) || null
  );
}

// ---------------------------------------------------------------------------
// Retry dedup
// ---------------------------------------------------------------------------

interface RawCase {
  name: string;
  classname: string | null;
  outcome: CaseOutcome;
  failureType: string | null;
  failureMessage: string | null;
  timeSec: number;
}

function dedup(raw: RawCase[], suiteName: string): CaseResult[] {
  // Group by (suiteName, caseName, classname) in document order
  type Key = string;
  const groups = new Map<Key, RawCase[]>();
  const order: Key[] = [];

  for (const c of raw) {
    const key = `${suiteName}\0${c.name}\0${c.classname ?? ""}`;
    if (!groups.has(key)) {
      groups.set(key, []);
      order.push(key);
    }
    groups.get(key)?.push(c);
  }

  return order.flatMap((key): CaseResult[] => {
    const group = groups.get(key);
    if (!group || group.length === 0) {
      return [];
    }
    const last = group.at(-1);
    if (!last) {
      return [];
    }
    const attempts = group.length;
    const flaked =
      attempts > 1 &&
      last.outcome === "pass" &&
      group.slice(0, -1).some((c) => c.outcome === "fail");
    return [
      {
        name: last.name,
        classname: last.classname,
        outcome: last.outcome,
        attempts,
        flaked,
        failureType: last.failureType,
        failureMessage: last.failureMessage,
        timeSec: last.timeSec,
      },
    ];
  });
}

// ---------------------------------------------------------------------------
// Parsing one <testsuite> element
// ---------------------------------------------------------------------------

function parseSuite(
  suiteObj: Record<string, unknown>,
  origin: SuiteOrigin,
): SuiteResult {
  const name = attr(suiteObj, "name");
  const file = attr(suiteObj, "file") || null;

  const rawCases: RawCase[] = [];
  const testcases =
    (suiteObj.testcase as Record<string, unknown>[] | undefined) ?? [];

  for (const tc of testcases) {
    const caseName = attr(tc, "name");
    const classname = attr(tc, "classname") || null;
    const timeSec = Number(attr(tc, "time")) || 0;

    const failures =
      (tc.failure as Record<string, unknown>[] | undefined) ?? [];
    const errors = (tc.error as Record<string, unknown>[] | undefined) ?? [];
    const skipped = tc.skipped !== undefined && tc.skipped !== null;

    let outcome: CaseOutcome = "pass";
    let failureType: string | null = null;
    let failureMessage: string | null = null;

    if (failures.length > 0) {
      outcome = "fail";
      const [f] = failures;
      failureType = attr(f, "type") || null;
      failureMessage = normaliseMessage(
        cdataText(f["#cdata"] as Cdata | undefined) ?? attr(f, "message"),
      );
    } else if (errors.length > 0) {
      // <error> counts as a failure — deliberate divergence from ci-search
      outcome = "fail";
      const [e] = errors;
      failureType = attr(e, "type") || "error";
      failureMessage = normaliseMessage(
        cdataText(e["#cdata"] as Cdata | undefined) ?? attr(e, "message"),
      );
    } else if (skipped) {
      outcome = "skip";
    }

    rawCases.push({
      name: caseName,
      classname,
      outcome,
      failureType,
      failureMessage,
      timeSec,
    });
  }

  const cases = dedup(rawCases, name);

  let passed = 0;
  let failed = 0;
  let skipped = 0;
  let flaked = 0;
  for (const c of cases) {
    if (c.outcome === "pass" && !c.flaked) {
      passed += 1;
    } else if (c.outcome === "pass" && c.flaked) {
      passed += 1;
      flaked += 1;
    } else if (c.outcome === "fail") {
      failed += 1;
    } else if (c.outcome === "skip") {
      skipped += 1;
    }
  }

  return {
    name,
    file,
    origin,
    cases,
    counts: { total: cases.length, passed, failed, skipped, flaked },
    ran: cases.some((c) => c.outcome !== "skip"),
  };
}

// ---------------------------------------------------------------------------
// Parse a full XML document
// ---------------------------------------------------------------------------

export interface ParseResult {
  suites: SuiteResult[];
  unwrapped: boolean;
}

export function parseJunit(xml: string): ParseResult {
  let doc: Record<string, unknown>;
  try {
    doc = parser.parse(xml) as Record<string, unknown>;
  } catch {
    return { suites: [], unwrapped: false };
  }

  let suiteArray: Record<string, unknown>[];
  let unwrapped = false;

  if (doc.testsuites) {
    // Root <testsuites>
    const ts = doc.testsuites as Record<string, unknown>[];
    const root = ts[0] ?? {};
    suiteArray =
      (root.testsuite as Record<string, unknown>[] | undefined) ?? [];
  } else if (doc.testsuite) {
    // Bare <testsuite>
    const ts = doc.testsuite as Record<string, unknown>[];
    suiteArray = ts;
    unwrapped = true;
  } else {
    return { suites: [], unwrapped: false };
  }

  const suites: SuiteResult[] = [];

  for (const s of suiteArray) {
    const suiteName = attr(s, "name");
    // Drop Root Suite placeholders (Cypress emits one per spec with tests="0")
    const testCount = Number(attr(s, "tests"));
    if (
      suiteName === "Root Suite" &&
      (Number.isNaN(testCount) || testCount === 0)
    ) {
      continue;
    }

    const origin: SuiteOrigin = isCiOperatorJunit(suiteName)
      ? "ci-operator"
      : "test";
    suites.push(parseSuite(s, origin));
  }

  return { suites, unwrapped };
}
