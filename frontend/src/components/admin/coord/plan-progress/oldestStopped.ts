/**
 * What Home's own read knows about the stopped plans: how many there are, and
 * the oldest few of each repository. The page "Subprojects" shows these where
 * coord answers its list of stopped plans with a 404.
 */

import { planTitle } from "@/app/(app)/admin/coord/plans/planList";
import { parseProjectState } from "@/components/admin/coord/coordHomeStatus";
import { msOf, withoutMarks } from "./words";

export interface OldPlan {
  slug: string;
  title: string;
  repos: string[];
  changedAt: string | null;
}

export interface OldestStopped {
  total: number;
  /** The most plans that one repository has here. */
  ofEach: number;
  /** The oldest change first; plans without one last. */
  plans: OldPlan[];
}

/** Null when coord could not read it. */
export function oldestStopped(raw: unknown): OldestStopped | null {
  const view = parseProjectState(raw)?.onTrack;
  const total = view?.totals?.stalled ?? null;
  if (!view || total === null) return null;
  const plans = new Map<string, OldPlan>();
  let ofEach = 0;
  for (const { key, named } of view.groups ?? []) {
    const units = named.stalled?.units ?? [];
    ofEach = Math.max(ofEach, units.length);
    for (const unit of units) {
      const plan = plans.get(unit.slug) ?? {
        slug: unit.slug,
        title: withoutMarks(planTitle(unit.title, unit.slug)),
        repos: [],
        changedAt: unit.lastRecordedChangeAt ?? unit.firstInProgressAt,
      };
      if (key !== null) plan.repos.push(key);
      plans.set(unit.slug, plan);
    }
  }
  const age = (p: OldPlan) => msOf(p.changedAt) ?? Infinity;
  return {
    total,
    ofEach,
    plans: [...plans.values()].sort((a, b) =>
      age(a) === age(b) ? 0 : age(a) - age(b)
    ),
  };
}
