"use client";

/**
 * /admin/coord/plans — the plan list, and behind `?view=records` the check of
 * each plan's status across the three places that record it.
 */

import { Suspense } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { PlanListView } from "./PlanListView";
import { parseTab } from "./planList";
import { RecordCheckView } from "./RecordCheckView";

function PlansPage() {
  const params = useSearchParams();
  if (params.get("view") === "records") {
    return (
      <>
        <p className="px-3 pt-3 text-sm sm:px-6 sm:pt-6">
          <Link className="underline" href="/admin/coord/plans">
            Back to the plan list
          </Link>
        </p>
        <RecordCheckView />
      </>
    );
  }
  return (
    <PlanListView
      tab={parseTab(params.get("tab"))}
      q={(params.get("q") ?? "").trim()}
    />
  );
}

export default function CoordPlansPage() {
  return (
    <Suspense fallback={null}>
      <PlansPage />
    </Suspense>
  );
}
