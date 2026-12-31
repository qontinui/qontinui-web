import type { Metadata } from "next";

import { LandingPage } from "./_landing/landing-page";

const TITLE = "Qontinui — the automated factory for complex applications";
const DESCRIPTION =
  "Describe the software you need. Qontinui plans it, estimates the timeline and the cost, and builds it on its own, with daily updates and live product demos.";

// Card images come from the root segment's `opengraph-image.tsx` / `twitter-image.tsx`, never from
// `images` here: Next merges a file-based card only into a segment whose own `openGraph` / `twitter`
// has no `images` key (see the (marketing) layout for the incident behind that rule).
export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  openGraph: {
    title: TITLE,
    description: DESCRIPTION,
    siteName: "Qontinui",
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: TITLE,
    description: DESCRIPTION,
  },
};

export default function Home() {
  return <LandingPage />;
}
