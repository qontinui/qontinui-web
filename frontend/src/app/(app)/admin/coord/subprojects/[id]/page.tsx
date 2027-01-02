"use client";

/**
 * `/admin/coord/subprojects/[id]` — an id opens a session group; anything else
 * is the name of a plan and opens how far that plan got.
 */

import { useParams } from "next/navigation";
import { PlanPage } from "@/components/admin/coord/plan-progress/PlanPage";
import { UUID_RE } from "@/components/admin/coord/spawnModel";
import { GroupPage } from "./GroupPage";

/** The router hands a name over as the address spells it. */
function decoded(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export default function SubprojectPage() {
  const raw = useParams<{ id: string }>()?.id ?? "";
  const key = decoded(raw);
  // Another address is another page: nothing of the last one stays.
  return UUID_RE.test(key) ? (
    <GroupPage key={key} id={key} />
  ) : (
    <PlanPage key={key} slug={key} />
  );
}
