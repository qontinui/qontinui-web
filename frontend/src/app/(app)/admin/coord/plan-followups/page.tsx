"use client";

/** /admin/coord/plan-followups: the work plans left undone. */

import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { FollowupListView } from "./FollowupListView";
import { parseSize, parseView } from "./followupStatus";

function FollowupsPage() {
  const params = useSearchParams();
  return (
    <FollowupListView
      view={parseView(params.get("tab"))}
      size={parseSize(params.get("size"))}
      repo={params.get("repo")?.trim() || null}
    />
  );
}

export default function CoordPlanFollowupsPage() {
  return (
    <Suspense fallback={null}>
      <FollowupsPage />
    </Suspense>
  );
}
