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

/** Text of one or several CDATA sections; the parser yields a string or an array of them. */
function cdataText(v: unknown): string | null {
  if (typeof v === "string") {
    return v.trim() || null;
  }
  if (Array.isArray(v)) {
    return (v as string[]).join("").trim() || null;
  }
  return null;
}

function attr(obj: Record<string, unknown>, name: string): string {
  const v = obj[`@_${name}`];
  return typeof v === "string" ? v : "";
}

/**
 * A `<failure>`/`<error>` element. fast-xml-parser collapses an element that
 * has text but no attributes to a bare string, so the node is not always an
 * object.
 */
type FailureNode = string | Record<string, unknown>;

/** Attribute of a failure node, empty when the node collapsed to a string. */
function nodeAttr(node: FailureNode, name: string): string {
  return typeof node === "string" ? "" : attr(node, name);
}

/**
 * Body text of a `<failure>`/`<error>` element.
 *
 * Playwright and jest wrap the body in CDATA, but gotestsum and ci-operator's
 * own `junit_operator.xml` — present in every prow run — write it as plain
 * text. The parser puts that text under `#text` when the element carries
 * attributes and makes the whole node a string when it does not; reading only
 * CDATA drops the entire failure report in both shapes.
 */
function elementBody(node: FailureNode): string | null {
  if (typeof node === "string") {
    return node.trim() || null;
  }
  const cdata = cdataText(node["#cdata"]);
  if (cdata) {
    return cdata;
  }
  const text = node["#text"];
  return typeof text === "string" && text.trim() ? text : null;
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
  // Group by (suiteName, caseName, classname). A Map iterates in insertion
  // order, so document order is preserved without a separate key list — and
  // every group holds at least the case that created it.
  const groups = new Map<string, RawCase[]>();

  for (const c of raw) {
    const key = `${suiteName}\0${c.name}\0${c.classname ?? ""}`;
    const group = groups.get(key);
    if (group) {
      group.push(c);
    } else {
      groups.set(key, [c]);
    }
  }

  return [...groups.values()].map((group): CaseResult => {
    const attempts = group.length;
    const last = group[attempts - 1];
    const flaked =
      attempts > 1 &&
      last.outcome === "pass" &&
      group.slice(0, -1).some((c) => c.outcome === "fail");
    return {
      name: last.name,
      classname: last.classname,
      outcome: last.outcome,
      attempts,
      flaked,
      failureType: last.failureType,
      failureMessage: last.failureMessage,
      timeSec: last.timeSec,
    };
  });
}

// ---------------------------------------------------------------------------
// Parsing one <testsuite> element
// ---------------------------------------------------------------------------

function summarize(cases: CaseResult[]): Pick<SuiteResult, "counts" | "ran"> {
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  let flaked = 0;
  for (const c of cases) {
    if (c.outcome === "pass") {
      passed += 1;
      if (c.flaked) {
        flaked += 1;
      }
    } else if (c.outcome === "fail") {
      failed += 1;
    } else {
      skipped += 1;
    }
  }
  return {
    counts: { total: cases.length, passed, failed, skipped, flaked },
    ran: cases.some((c) => c.outcome !== "skip"),
  };
}

/**
 * Collapse `<testsuite>` elements that share a name into one SuiteResult.
 *
 * jest emits one element per test file, so two files whose top-level
 * `describe()` text matches produce two same-named elements in one document
 * (14 of them in the frontend job). Every consumer indexes suites by name, so
 * an unmerged duplicate is invisible — its failures never reach the heatmap.
 *
 * Cases are unioned rather than deduped: same-named elements are distinct
 * suites that happen to share a title, not retries of one another.
 */
export function mergeSuitesByName(suites: SuiteResult[]): SuiteResult[] {
  const byName = new Map<string, SuiteResult>();
  for (const suite of suites) {
    const existing = byName.get(suite.name);
    if (existing) {
      const cases = [...existing.cases, ...suite.cases];
      byName.set(suite.name, {
        ...existing,
        file: existing.file ?? suite.file,
        cases,
        ...summarize(cases),
      });
    } else {
      byName.set(suite.name, suite);
    }
  }
  return [...byName.values()];
}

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

    const failures = (tc.failure as FailureNode[] | undefined) ?? [];
    const errors = (tc.error as FailureNode[] | undefined) ?? [];
    const skipped = tc.skipped !== undefined && tc.skipped !== null;

    let outcome: CaseOutcome = "pass";
    let failureType: string | null = null;
    let failureMessage: string | null = null;

    if (failures.length > 0) {
      outcome = "fail";
      const [f] = failures;
      failureType = nodeAttr(f, "type") || null;
      failureMessage = normaliseMessage(
        elementBody(f) ?? nodeAttr(f, "message"),
      );
    } else if (errors.length > 0) {
      // <error> counts as a failure — deliberate divergence from ci-search
      outcome = "fail";
      const [e] = errors;
      failureType = nodeAttr(e, "type") || "error";
      failureMessage = normaliseMessage(
        elementBody(e) ?? nodeAttr(e, "message"),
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

  return { name, file, origin, cases, ...summarize(cases) };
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
    // isArray() guarantees a non-empty array whenever the key is present.
    const [root] = doc.testsuites as Record<string, unknown>[];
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
  // Cypress/Mocha put the spec path on the empty "Root Suite" placeholder, not
  // on the describe-block suite that follows it. SuiteStat.searchTerm needs
  // that path, so carry it forward to the suites the placeholder introduces.
  let specFile: string | null = null;

  for (const s of suiteArray) {
    const suiteName = attr(s, "name");
    // Drop Root Suite placeholders (Cypress emits one per spec with tests="0")
    const testCount = Number(attr(s, "tests"));
    if (
      suiteName === "Root Suite" &&
      (Number.isNaN(testCount) || testCount === 0)
    ) {
      specFile = attr(s, "file") || null;
      continue;
    }

    const origin: SuiteOrigin = isCiOperatorJunit(suiteName)
      ? "ci-operator"
      : "test";
    const parsed = parseSuite(s, origin);
    suites.push(parsed.file ? parsed : { ...parsed, file: specFile });
  }

  return { suites: mergeSuitesByName(suites), unwrapped };
}
