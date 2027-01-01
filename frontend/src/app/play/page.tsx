import type { ResolvingMetadata } from "next";
import { notFound } from "next/navigation";

import { pageMetadata } from "../_landing/page-metadata";
import { PlayPage } from "../_landing/play/play-page";
import { playIsOn } from "../_landing/play/switch";
import { PAGE } from "../_landing/play/words";

const describePage = pageMetadata(PAGE.title, PAGE.description);

export function generateMetadata(props: unknown, parent: ResolvingMetadata) {
  if (!playIsOn()) notFound();
  return describePage(props, parent);
}

export default function Play() {
  if (!playIsOn()) notFound();
  return <PlayPage />;
}
