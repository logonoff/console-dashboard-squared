import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { gcsGetText } from "./gcs";
import {
  fetchQeAgentArtifacts,
  findQeAgentManifestPath,
  parseQeAgentResult,
} from "./qeAgent";

vi.mock("./gcs", () => ({ gcsGetText: vi.fn<typeof gcsGetText>() }));

const manifestJson = readFileSync(
  path.join(__dirname, "__fixtures__/console-flake-result.json"),
  "utf8",
);
const patchText = readFileSync(
  path.join(__dirname, "__fixtures__/console-flake-fix.patch"),
  "utf8",
);

const RUN_PREFIX =
  "pr-logs/pull/openshift_console/17377/pull-ci-openshift-console-main-e2e-gcp-console/2112292663146319872/";
const QE_DIR = `${RUN_PREFIX}artifacts/e2e-gcp-console/openshift-console-qe-agent/artifacts`;
const MANIFEST = `${QE_DIR}/console-flake-result.json`;
const PATCH = `${QE_DIR}/console-flake-fix.patch`;
const ANALYSIS = `${QE_DIR}/console-flake-analysis.md`;

const fullListing = [
  `${RUN_PREFIX}junit-playwright.xml`,
  `${RUN_PREFIX}artifacts/e2e-gcp-console/junit.xml`,
  MANIFEST,
  ANALYSIS,
  PATCH,
  `${QE_DIR}/console-flake-evidence/verification.json`,
  `${QE_DIR}/console-flake-evidence/screenshots/shot-1.png`,
  `${QE_DIR}/qe-agent-commands.log`,
];

beforeEach(() => {
  vi.resetAllMocks();
});

describe("findQeAgentManifestPath", () => {
  it("finds the manifest in a run listing", () => {
    expect(findQeAgentManifestPath(fullListing)).toBe(MANIFEST);
  });

  it("matches any test-step directory name", () => {
    const names = [
      "pr-logs/x/artifacts/e2e-cypress/openshift-console-qe-agent/artifacts/console-flake-result.json",
    ];
    expect(findQeAgentManifestPath(names)).toBe(names[0]);
  });

  it("returns null when the run has no QE-agent artifacts", () => {
    expect(findQeAgentManifestPath([`${RUN_PREFIX}junit.xml`])).toBeNull();
  });

  it("ignores manifests nested deeper than the artifacts directory", () => {
    expect(
      findQeAgentManifestPath([`${QE_DIR}/nested/console-flake-result.json`]),
    ).toBeNull();
  });

  it("picks deterministically when several steps produced artifacts", () => {
    const a =
      "pr-logs/x/artifacts/step-a/openshift-console-qe-agent/artifacts/console-flake-result.json";
    const b =
      "pr-logs/x/artifacts/step-b/openshift-console-qe-agent/artifacts/console-flake-result.json";
    expect(findQeAgentManifestPath([b, a])).toBe(a);
  });
});

describe("parseQeAgentResult", () => {
  it("parses the real manifest from the live build", () => {
    const parsed = parseQeAgentResult(JSON.parse(manifestJson));
    expect(parsed.classification).toHaveLength(3);
    expect(parsed.classification[0]).toEqual({
      classification: "test_defect",
      name: "Cluster configuration customization › DC-01-TC01: Disable All services Add page action",
      observedFlaky: true,
      project: "dev-console",
      spec: "dev-console/cluster-customization.spec.ts",
    });
    expect(parsed.targets).toEqual([
      {
        name: "Cluster configuration customization › DC-01-TC01: Disable All services Add page action",
        project: "dev-console",
        spec: "dev-console/cluster-customization.spec.ts",
      },
    ]);
    expect(parsed.patchFile).toBe("console-flake-fix.patch");
    expect(parsed.verificationStatus).toBe("unverified");
    expect(parsed.verifiedRuns).toBe(0);
    expect(parsed.reason).toBe("lint failed");
    expect(parsed.testedCommit).toBe(
      "9c2fd63734abb3a3a23e4c02ae27fcbf95962e1b",
    );
    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.jobName).toBe(
      "pull-ci-openshift-console-main-e2e-gcp-console",
    );
  });

  it("degrades unknown shapes to empty defaults", () => {
    const parsed = parseQeAgentResult({});
    expect(parsed.classification).toEqual([]);
    expect(parsed.targets).toEqual([]);
    expect(parsed.patchFile).toBeNull();
    expect(parsed.verificationStatus).toBeNull();
    expect(parsed.verifiedRuns).toBeNull();
    expect(parsed.reason).toBeNull();
    expect(parsed.testedCommit).toBeNull();
    expect(parsed.schemaVersion).toBeNull();
  });

  it("drops classification entries without a spec and tolerates garbage", () => {
    const parsed = parseQeAgentResult({
      classification: [
        "garbage",
        { classification: "test_defect", name: "x" },
        { classification: "test_defect", name: "y", spec: "a.spec.ts" },
      ],
      targets: [{ spec: "a.spec.ts" }],
    });
    expect(parsed.classification).toEqual([
      {
        classification: "test_defect",
        name: "y",
        observedFlaky: false,
        project: null,
        spec: "a.spec.ts",
      },
    ]);
    expect(parsed.targets).toEqual([
      { name: "(unnamed)", project: null, spec: "a.spec.ts" },
    ]);
  });
});

describe("fetchQeAgentArtifacts", () => {
  it("downloads the manifest, patch, and analysis for a run with artifacts", async () => {
    vi.mocked(gcsGetText).mockImplementation(async (p: string) => {
      if (p === MANIFEST) return manifestJson;
      if (p === PATCH) return patchText;
      if (p === ANALYSIS) return "# Console e2e failure analysis";
      return null;
    });

    const artifacts = await fetchQeAgentArtifacts(fullListing);
    expect(artifacts).not.toBeNull();
    expect(artifacts?.manifestPath).toBe(MANIFEST);
    expect(artifacts?.patchPath).toBe(PATCH);
    expect(artifacts?.analysisPath).toBe(ANALYSIS);
    expect(artifacts?.evidenceDirPath).toBe(
      `${QE_DIR}/console-flake-evidence/`,
    );
    expect(artifacts?.patchContent).toBe(patchText);
    expect(artifacts?.analysisMd).toBe("# Console e2e failure analysis");
    expect(artifacts?.targets[0]?.spec).toBe(
      "dev-console/cluster-customization.spec.ts",
    );
    // Only the three known artifacts are fetched — nothing else from the listing
    expect(gcsGetText).toHaveBeenCalledTimes(3);
  });

  it("returns null without any request when the listing has no manifest", async () => {
    expect(await fetchQeAgentArtifacts([`${RUN_PREFIX}junit.xml`])).toBeNull();
    expect(gcsGetText).not.toHaveBeenCalled();
  });

  it("omits the patch when it is referenced but missing from the listing", async () => {
    vi.mocked(gcsGetText).mockResolvedValue(manifestJson);
    const listing = fullListing.filter((n) => n !== PATCH);
    const artifacts = await fetchQeAgentArtifacts(listing);
    expect(artifacts?.patchFile).toBe("console-flake-fix.patch");
    expect(artifacts?.patchPath).toBeNull();
    expect(artifacts?.patchContent).toBeNull();
    expect(gcsGetText).toHaveBeenCalledTimes(2); // manifest + analysis only
  });

  it("omits the evidence directory when no evidence objects exist", async () => {
    vi.mocked(gcsGetText).mockResolvedValue(manifestJson);
    const listing = fullListing.filter(
      (n) => !n.includes("console-flake-evidence/"),
    );
    const artifacts = await fetchQeAgentArtifacts(listing);
    expect(artifacts?.evidenceDirPath).toBeNull();
  });

  it("throws on an invalid manifest JSON", async () => {
    vi.mocked(gcsGetText).mockResolvedValue("{not json");
    await expect(fetchQeAgentArtifacts(fullListing)).rejects.toThrow(
      /Invalid QE-agent manifest JSON/,
    );
  });

  it("returns null when the manifest download 404s", async () => {
    vi.mocked(gcsGetText).mockResolvedValue(null);
    expect(await fetchQeAgentArtifacts(fullListing)).toBeNull();
  });
});
