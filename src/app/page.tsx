import type { Metadata } from "next";
import { DashboardClient } from "@/components/dashboard/DashboardClient";

// oxlint-disable-next-line react/only-export-components -- Next.js requires the metadata export next to the page component
export const metadata: Metadata = { title: "CI Watcher" };

export default function Home() {
  return <DashboardClient />;
}
