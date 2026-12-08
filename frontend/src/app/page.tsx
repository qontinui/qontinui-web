import type { Metadata } from "next";

import { LandingPage } from "./_landing/landing-page";

const TITLE = "Qontinui — software built by a factory of AI agents";
const DESCRIPTION =
  "Qontinui builds web and mobile software with a factory of AI agents: planned, written, tested in the running app and shipped, with a record of every change. See two products it built.";

// Card images come from the root segment's `opengraph-image.tsx` / `twitter-image.tsx`, never from
// `images` here: Next merges a file-based card only into a segment whose own `openGraph` / `twitter`
// has no `images` key (see the (marketing) layout for the incident behind that rule).
export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  openGraph: { title: TITLE, description: DESCRIPTION, siteName: "Qontinui", type: "website" },
  twitter: { card: "summary_large_image", title: TITLE, description: DESCRIPTION },
};

export default function Home() {
  return <LandingPage />;
}
