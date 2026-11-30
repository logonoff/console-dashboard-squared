"use client";

import {
  Button,
  CodeBlock,
  CodeBlockCode,
  DescriptionList,
  DescriptionListDescription,
  DescriptionListGroup,
  DescriptionListTerm,
  DrawerActions,
  DrawerCloseButton,
  DrawerHead,
  DrawerPanelBody,
  DrawerPanelContent,
  Flex,
  FlexItem,
  Label,
  Tab,
  Tabs,
  TabTitleText,
  Title,
} from "@patternfly/react-core";
import { RhUiExternalLinkIcon } from "@patternfly/react-icons";
import { useState } from "react";
import { dptoolsUrl, gcsObjectUrl } from "@/lib/ci/links";
import { prUrl, type Repository } from "@/lib/ci/repository";
import type {
  Analysis,
  DevVersionResult,
  QeAgentSuiteRun,
  SuiteStat,
} from "@/lib/ci/types";
import { BugPromptPanel } from "./BugPromptPanel";

/** Last path segment of a spec path; split() always yields at least one. */
function basename(name: string): string {
  const segments = name.split("/");
  // oxlint-disable-next-line unicorn/prefer-at -- .at() widens to string | undefined, adding a fallback branch split() can never reach
  return segments[segments.length - 1];
}

interface Props {
  suite: SuiteStat;
  analysis: Analysis;
  devVersion: DevVersionResult;
  repo: Repository;
  onClose: () => void;
}

function rateLabel(rate: number, k: number, n: number): string {
  return `${Math.round(rate * 100)}% (${k}/${n})`;
}

function classificationColor(
  classification: string,
): "blue" | "orange" | "grey" {
  if (classification === "test_defect") {
    return "blue";
  }
  if (classification === "product_defect") {
    return "orange";
  }
  return "grey";
}

/** Verification status label for one QE-agent run. */
function VerificationLabel({ run }: { run: QeAgentSuiteRun }) {
  const status = run.verificationStatus ?? "unknown";
  const color =
    status === "verified"
      ? ("green" as const)
      : status === "unverified"
        ? ("orange" as const)
        : ("grey" as const);
  const detail: string[] = [];
  if (run.reason) {
    detail.push(`reason: ${run.reason}`);
  }
  if (run.verifiedRuns !== null && run.verifiedRuns > 0) {
    detail.push(
      `${run.verifiedRuns} verified run${run.verifiedRuns !== 1 ? "s" : ""}`,
    );
  }
  return (
    <>
      <Label color={color} isCompact>
        {status}
      </Label>
      {detail.length > 0 && (
        <span
          style={{
            fontSize: 12,
            color: "var(--pf-t--global--text--color--subtle)",
            marginLeft: 4,
          }}
        >
          {detail.join(" — ")}
        </span>
      )}
    </>
  );
}

/** One QE-agent run row inside the drawer's QE agent tab. */
function QeAgentRunRow({
  run,
  repo,
}: {
  run: QeAgentSuiteRun;
  repo: Repository;
}) {
  const subtle = "var(--pf-t--global--text--color--subtle)";
  return (
    <div
      style={{
        marginBottom: 20,
        paddingBottom: 12,
        borderBottom: "1px solid var(--pf-t--global--border--color--default)",
        fontSize: 13,
      }}
    >
      <div style={{ marginBottom: 4 }}>
        <Button
          component="a"
          href={run.spyglassUrl}
          target="_blank"
          rel="noreferrer"
          variant="link"
          isInline
          icon={<RhUiExternalLinkIcon />}
          iconPosition="end"
        >
          {run.buildId}
        </Button>{" "}
        {run.startedIso.slice(0, 10)}
        {run.prNumber !== null && (
          <>
            {" — PR "}
            <Button
              component="a"
              href={prUrl(repo, run.prNumber)}
              target="_blank"
              rel="noreferrer"
              variant="link"
              isInline
            >
              #{run.prNumber}
            </Button>
          </>
        )}
      </div>
      <div style={{ marginBottom: 4 }}>
        Verification: <VerificationLabel run={run} />
        {run.testedCommit && (
          <>
            {" · commit "}
            <code style={{ fontSize: 11 }}>{run.testedCommit.slice(0, 9)}</code>
          </>
        )}
      </div>
      {run.classifications.map((c) => (
        <div key={c.name} style={{ marginBottom: 2 }}>
          <Label color={classificationColor(c.classification)} isCompact>
            {c.classification}
          </Label>{" "}
          {c.name}
          {c.observedFlaky && (
            <span style={{ color: subtle, fontSize: 12 }}>
              {" "}
              (observed flaky)
            </span>
          )}
        </div>
      ))}
      {run.hasPatch ? (
        <div style={{ marginTop: 8 }}>
          <p style={{ fontWeight: 600, marginBottom: 4 }}>Proposed fix</p>
          {run.patchContent ? (
            <CodeBlock>
              <CodeBlockCode>{run.patchContent}</CodeBlockCode>
            </CodeBlock>
          ) : (
            <p style={{ color: subtle }}>
              Patch content unavailable — open the patch file below.
            </p>
          )}
        </div>
      ) : (
        <p style={{ color: subtle, marginTop: 6 }}>
          No fix proposed for this suite in this run.
        </p>
      )}
      <div style={{ marginTop: 6 }}>
        {run.analysisPath && (
          <Button
            component="a"
            href={gcsObjectUrl(run.analysisPath)}
            target="_blank"
            rel="noreferrer"
            variant="link"
            isInline
            icon={<RhUiExternalLinkIcon />}
            iconPosition="end"
          >
            analysis.md
          </Button>
        )}
        {run.patchPath && (
          <Button
            component="a"
            href={gcsObjectUrl(run.patchPath)}
            target="_blank"
            rel="noreferrer"
            variant="link"
            isInline
            icon={<RhUiExternalLinkIcon />}
            iconPosition="end"
          >
            patch
          </Button>
        )}
        {run.evidenceDirPath && (
          <Button
            component="a"
            href={gcsObjectUrl(run.evidenceDirPath)}
            target="_blank"
            rel="noreferrer"
            variant="link"
            isInline
            icon={<RhUiExternalLinkIcon />}
            iconPosition="end"
          >
            evidence
          </Button>
        )}
      </div>
    </div>
  );
}

export function SuiteDetailPanel({
  suite,
  analysis,
  devVersion,
  repo,
  onClose,
}: Props) {
  const [activeTab, setActiveTab] = useState(0);

  const searchUrl = dptoolsUrl({
    searchTerm: suite.searchTerm,
    jobName: analysis.job.name,
    windowDays: analysis.windowDays,
  });

  return (
    <DrawerPanelContent widths={{ default: "width_50" }}>
      <DrawerHead>
        <Flex direction={{ default: "column" }} gap={{ default: "gapXs" }}>
          <FlexItem>
            <Title headingLevel="h3" size="md">
              {basename(suite.name)}
            </Title>
          </FlexItem>
          <FlexItem>
            <code style={{ fontSize: 11, wordBreak: "break-all" }}>
              {suite.name}
            </code>
          </FlexItem>
          {suite.origin === "ci-operator" && (
            <FlexItem>
              <Label color="grey" isCompact>
                CI operator step
              </Label>
            </FlexItem>
          )}
        </Flex>
        <DrawerActions>
          <DrawerCloseButton onClick={onClose} />
        </DrawerActions>
      </DrawerHead>

      <DrawerPanelBody>
        <Flex direction={{ default: "column" }} gap={{ default: "gapMd" }}>
          {/* Stats */}
          <FlexItem>
            <DescriptionList
              isHorizontal
              columnModifier={{ default: "2Col" }}
              isCompact
            >
              <DescriptionListGroup>
                <DescriptionListTerm>Unhealthy rate</DescriptionListTerm>
                <DescriptionListDescription>
                  {rateLabel(
                    suite.unhealthyRate,
                    suite.failedIn + suite.flakedIn,
                    suite.appearedIn,
                  )}
                </DescriptionListDescription>
              </DescriptionListGroup>
              <DescriptionListGroup>
                <DescriptionListTerm>Hard failure rate</DescriptionListTerm>
                <DescriptionListDescription>
                  {rateLabel(
                    suite.failureRate,
                    suite.failedIn,
                    suite.appearedIn,
                  )}
                </DescriptionListDescription>
              </DescriptionListGroup>
              <DescriptionListGroup>
                <DescriptionListTerm>Flake rate</DescriptionListTerm>
                <DescriptionListDescription>
                  {rateLabel(suite.flakeRate, suite.flakedIn, suite.appearedIn)}
                </DescriptionListDescription>
              </DescriptionListGroup>
              <DescriptionListGroup>
                <DescriptionListTerm>Runs in window</DescriptionListTerm>
                <DescriptionListDescription>
                  {suite.appearedIn}
                </DescriptionListDescription>
              </DescriptionListGroup>
            </DescriptionList>
          </FlexItem>

          {/* dptools link */}
          <FlexItem>
            <Button
              component="a"
              href={searchUrl}
              target="_blank"
              rel="noreferrer"
              variant="primary"
              icon={<RhUiExternalLinkIcon />}
              iconPosition="end"
            >
              Search across jobs (dptools)
            </Button>
          </FlexItem>

          {/* Tabs */}
          <FlexItem>
            <Tabs
              activeKey={activeTab}
              onSelect={(_e, k) => {
                setActiveTab(Number(k));
              }}
              aria-label="Suite details"
            >
              <Tab
                eventKey={0}
                title={<TabTitleText>Failing runs</TabTitleText>}
              >
                <div style={{ padding: "8px 0" }}>
                  {suite.failingBuildIds.length === 0 ? (
                    <p>No hard failures in this window.</p>
                  ) : (
                    suite.failingBuildIds.map((bid) => {
                      const build = analysis.builds.find((b) => b.id === bid);
                      return (
                        <div
                          key={bid}
                          style={{ marginBottom: 6, fontSize: 13 }}
                        >
                          <Button
                            component="a"
                            href={build?.spyglassUrl}
                            target="_blank"
                            rel="noreferrer"
                            variant="link"
                            isInline
                            icon={<RhUiExternalLinkIcon />}
                            iconPosition="end"
                          >
                            {bid}
                          </Button>{" "}
                          {build?.startedIso.slice(0, 10) ?? ""}
                          {build?.prNumber && (
                            <>
                              {" — PR "}
                              <Button
                                component="a"
                                href={prUrl(repo, build.prNumber)}
                                target="_blank"
                                rel="noreferrer"
                                variant="link"
                                isInline
                              >
                                #{build.prNumber}
                              </Button>
                            </>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </Tab>

              <Tab
                eventKey={1}
                title={<TabTitleText>Top failures</TabTitleText>}
              >
                <div style={{ padding: "8px 0" }}>
                  {suite.topCases.length === 0 ? (
                    <p>No failure details recorded.</p>
                  ) : (
                    suite.topCases.map((tc) => (
                      <div key={tc.name} style={{ marginBottom: 12 }}>
                        <p
                          style={{
                            fontWeight: 600,
                            fontSize: 13,
                            marginBottom: 4,
                          }}
                        >
                          {tc.name} — failed in {tc.failedIn}/{suite.appearedIn}{" "}
                          runs
                        </p>
                        {tc.messages.map((m) => (
                          <CodeBlock
                            key={m.message}
                            style={{ marginBottom: 4 }}
                          >
                            <CodeBlockCode>{m.message}</CodeBlockCode>
                          </CodeBlock>
                        ))}
                      </div>
                    ))
                  )}
                </div>
              </Tab>

              <Tab eventKey={2} title={<TabTitleText>OCPBUGS</TabTitleText>}>
                <div style={{ padding: "8px 0" }}>
                  <BugPromptPanel
                    analysis={analysis}
                    suite={suite}
                    devVersion={devVersion}
                    repo={repo}
                  />
                </div>
              </Tab>

              {suite.qeAgent && (
                <Tab eventKey={3} title={<TabTitleText>QE agent</TabTitleText>}>
                  <div style={{ padding: "8px 0" }}>
                    <p
                      style={{
                        fontSize: 13,
                        marginBottom: 12,
                      }}
                    >
                      The QE agent analyzed this suite in{" "}
                      <strong>{suite.qeAgent.analyzedIn}</strong> run(s) and
                      proposed a fix patch in{" "}
                      <strong>{suite.qeAgent.patchRuns}</strong> run(s). Patches
                      may be unverified — treat them as proposals.
                    </p>
                    {suite.qeAgent.runs.map((run) => (
                      <QeAgentRunRow key={run.buildId} run={run} repo={repo} />
                    ))}
                  </div>
                </Tab>
              )}
            </Tabs>
          </FlexItem>
        </Flex>
      </DrawerPanelBody>
    </DrawerPanelContent>
  );
}
