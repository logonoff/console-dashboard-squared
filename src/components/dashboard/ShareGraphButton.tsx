"use client";

import { Button, ClipboardCopy } from "@patternfly/react-core";
import { RhUiShareIcon } from "@patternfly/react-icons";
import { useState } from "react";
import styles from "./crpTimings.module.css";

export function ShareGraphButton({
  path,
  label,
}: {
  path: string | null;
  label: string;
}) {
  const [feedback, setFeedback] = useState<{
    path: string;
    copied: boolean;
    url: string;
  } | null>(null);
  const current = feedback?.path === path ? feedback : null;

  async function copyUrl() {
    if (!path) {
      return;
    }
    const url = new URL(path, window.location.origin).href;
    try {
      await navigator.clipboard.writeText(url);
      setFeedback({ path, copied: true, url });
    } catch {
      setFeedback({ path, copied: false, url });
    }
  }

  return (
    <div className={styles.shareAction}>
      <Button
        variant="secondary"
        size="sm"
        icon={<RhUiShareIcon />}
        aria-label={label}
        title="Copy the SVG API URL"
        isDisabled={!path}
        onClick={() => {
          void copyUrl();
        }}
      >
        Share
      </Button>
      <output>
        {current
          ? current.copied
            ? "URL copied"
            : "Could not copy. Copy the URL below."
          : ""}
      </output>
      {current && !current.copied && (
        <ClipboardCopy isReadOnly aria-label={`${label} URL`}>
          {current.url}
        </ClipboardCopy>
      )}
    </div>
  );
}
