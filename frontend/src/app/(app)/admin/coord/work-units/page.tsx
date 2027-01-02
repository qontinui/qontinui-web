"use client";

/**
 * /admin/coord/work-units — coord's record of work, for what the Plans page
 * cannot show. The tab and the search are in the address.
 */

import { Suspense } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { GlossaryTerm } from "@/components/console";
import { WorkUnitsView } from "./WorkUnitsView";
import { parseUnitTab } from "./workUnits";

const ABOUT = (
  <p className="text-xs text-muted-foreground">
    A <GlossaryTerm id="work_unit">work unit</GlossaryTerm> is coord&apos;s
    record of one piece of work. Work with a plan document is easier to follow
    on{" "}
    <Link className="underline" href="/admin/coord/plans">
      Plans
    </Link>
    , with who is working on it. Here is what that page cannot show.
  </p>
);

function WorkUnitsPage() {
  const params = useSearchParams();
  const q = (params.get("q") ?? "").trim();
  // Only the list of everything can be searched.
  return (
    <WorkUnitsView
      tab={q !== "" ? "all" : parseUnitTab(params.get("tab"))}
      q={q}
      about={ABOUT}
    />
  );
}

export default function CoordWorkUnitsListPage() {
  return (
    <Suspense fallback={null}>
      <WorkUnitsPage />
    </Suspense>
  );
}
