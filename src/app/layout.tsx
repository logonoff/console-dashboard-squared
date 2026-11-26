import type { Metadata } from "next";
import "@patternfly/react-core/dist/styles/base.css";
import "./globals.css";
import { AppShell } from "@/components/AppShell";
import { THEME_BOOTSTRAP, ThemeSync } from "@/components/ThemeSync";

// oxlint-disable-next-line react/only-export-components -- Next.js requires the metadata export next to the layout component
export const metadata: Metadata = {
  title: "Dashboard²",
  description: "OpenShift Console CI failure heatmap",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    // suppressHydrationWarning because the THEME_BOOTSTRAP script mutates
    // className before React hydrates, causing an intentional mismatch.
    <html lang="en" className="pf-v6-theme-glass" suppressHydrationWarning>
      <body>
        {/* Theme bootstrap must run before first paint to avoid a flash of the wrong theme. */}
        {/* oxlint-disable-next-line react/no-danger -- inlined THEME_BOOTSTRAP script is a trusted local constant */}
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOTSTRAP }} />
        <ThemeSync />
        <AppShell>{children}</AppShell>
      </body>
    </html>
  );
}
