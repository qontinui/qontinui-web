"use client";

/**
 * When this person last looked at one of the overlord's pages in this project.
 *
 * Kept in their browser, per project, page and person: two people who share a
 * browser do not see each other's visits. Without browser storage there is no
 * earlier visit, and the page says nothing about what changed since one.
 */

import { useEffect, useState } from "react";
import { useAuth } from "@/contexts/auth-context";
import { usePageWriteGuardContext } from "../../prompt-documents/_hooks/usePageWriteGuardContext";

export type OverlordPageName = "activity" | "rules" | "training";

/** Coming back within this time continues the visit. */
const SAME_VISIT_MS = 30 * 60_000;

/** Both times are ISO 8601. */
export interface Visit {
  /** When the page was last in front of the person. */
  seen: string;
  /** When the visit before this one ended; null on the first visit. */
  since: string | null;
}

/** The visit that `now` belongs to, given the one that is stored. */
export function nextVisit(stored: Visit | null, now: Date): Visit {
  const seen = now.toISOString();
  if (stored === null) return { seen, since: null };
  const away = now.getTime() - Date.parse(stored.seen);
  return { seen, since: away <= SAME_VISIT_MS ? stored.since : stored.seen };
}

function readVisit(key: string): Visit | null {
  try {
    const stored = JSON.parse(
      window.localStorage.getItem(key) ?? "null"
    ) as Partial<Visit> | null;
    const { seen, since } = stored ?? {};
    if (typeof seen !== "string" || Number.isNaN(Date.parse(seen))) return null;
    return { seen, since: typeof since === "string" ? since : null };
  } catch {
    return null;
  }
}

function writeVisit(key: string, visit: Visit): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(visit));
  } catch {
    // No storage: the next visit is a first one again.
  }
}

/**
 * The time of the last visit, or null: this is the first one, or the page does
 * not know yet who looks at which project. A tab that comes to the front again
 * after {@link SAME_VISIT_MS} starts a new visit without a reload.
 */
export function useLastVisit(page: OverlordPageName): string | null {
  const { user } = useAuth();
  const project = usePageWriteGuardContext()?.pageTenant;
  const [since, setSince] = useState<string | null>(null);
  const key =
    !user || project === undefined
      ? null
      : `qontinui.overlord.visit:${project ?? "no-project"}:${page}:${user.id}`;

  useEffect(() => {
    if (key === null) return;
    const arrive = () => {
      const visit = nextVisit(readVisit(key), new Date());
      writeVisit(key, visit);
      setSince(visit.since);
    };
    const leave = () => {
      const visit = readVisit(key);
      if (visit) writeVisit(key, { ...visit, seen: new Date().toISOString() });
    };
    const onVisibility = () =>
      document.visibilityState === "hidden" ? leave() : arrive();
    arrive();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      leave();
    };
  }, [key]);

  return since;
}
