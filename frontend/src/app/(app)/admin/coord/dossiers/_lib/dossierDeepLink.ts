/**
 * dossierDeepLink — the address `/admin/coord/dossiers` is read from and writes
 * back, so a reload, a shared link, the browser's back button and the menu's
 * own "Dossiers" link all mean what they say.
 *
 * The bare address is the default view: problems with no fix planned, seen in
 * the last 14 days, the most counted first.
 *
 * Keys the page writes:
 * - `tab=<id>` — {@link DOSSIER_TABS}.
 * - `seen=60` / `seen=all` — how far back "last seen" goes.
 * - `q=<text>` — search over the name and the title.
 * - `readiness=<value>` (repeatable) — coord owns the words; `none` is a
 *   dossier that gives none.
 * - `sort=<key>` and `order=asc|desc`.
 * - `slug=<dossier slug>` — one dossier, exactly.
 *
 * Older links carry no `tab`. They mean every state and every date, seen most
 * recently first, unless the link says otherwise. `remediation_state=<value>`
 * (repeatable) opens the one tab that holds all the named states, else All, so
 * it may show more than it named, never less.
 * `preset=no-plan` is `readiness=ready_for_pvi` with no fix planned.
 */

import type { DossierSort } from "@/lib/api/operations/coordDossiers";
import {
  DOSSIER_TABS,
  REMEDIATION_STATES,
  type DossierTabId,
} from "./dossierStatus";

export const DOSSIERS_PATH = "/admin/coord/dossiers";

/** The readiness word sessions write when a fix can be started. */
export const READY = "ready_for_pvi";

export type SeenWindow = "14" | "60" | "all";

/** The window in days, or null for every date. */
export function daysOf(seen: SeenWindow): number | null {
  return seen === "all" ? null : Number(seen);
}

const SORTS: readonly DossierSort[] = [
  "last_seen",
  "first_seen",
  "updated",
  "recurrence_count",
  "slug",
];

export interface DossierView {
  tab: DossierTabId;
  seen: SeenWindow;
  q: string;
  readiness: string[];
  slug: string | null;
  /** `null` = the tab's own order. */
  sort: DossierSort | null;
  order: "asc" | "desc" | null;
}

export const DEFAULT_VIEW: DossierView = {
  tab: "none",
  seen: "14",
  q: "",
  readiness: [],
  slug: null,
  sort: null,
  order: null,
};

function distinct(values: string[]): string[] {
  return [...new Set(values.map((v) => v.trim()).filter(Boolean))];
}

/** The one tab that holds every named state, else `all`. */
function tabOfStates(states: readonly string[]): DossierTabId {
  if (states.length === 0) return "all";
  return (
    DOSSIER_TABS.find(
      (t) =>
        t.states.length > 0 &&
        states.every((s) => (t.states as readonly string[]).includes(s))
    )?.id ?? "all"
  );
}

export function parseDossierView(search: string): DossierView {
  const params = new URLSearchParams(search);
  const preset = params.get("preset") === "no-plan";
  const slug = (params.get("slug") ?? "").trim() || null;
  const readiness = distinct(params.getAll("readiness"));
  const states = distinct(params.getAll("remediation_state")).filter((s) =>
    (REMEDIATION_STATES as readonly string[]).includes(s)
  );
  const rawSort = params.get("sort");
  const sort = SORTS.find((s) => s === rawSort) ?? null;
  const rawOrder = params.get("order");
  const order = rawOrder === "asc" || rawOrder === "desc" ? rawOrder : null;

  const rawTab = params.get("tab");
  const named = DOSSIER_TABS.find((t) => t.id === rawTab)?.id ?? null;
  const older =
    named === null &&
    (preset ||
      slug !== null ||
      readiness.length > 0 ||
      states.length > 0 ||
      sort !== null ||
      order !== null);

  const rawSeen = params.get("seen");
  const seen: SeenWindow =
    rawSeen === "14" || rawSeen === "60" || rawSeen === "all"
      ? rawSeen
      : older || slug !== null
        ? "all"
        : DEFAULT_VIEW.seen;

  return {
    tab:
      named ??
      (!older
        ? DEFAULT_VIEW.tab
        : preset && states.length === 0
          ? "none"
          : tabOfStates(states)),
    seen,
    q: (params.get("q") ?? "").trim(),
    readiness: readiness.length === 0 && preset ? [READY] : readiness,
    slug,
    // What an older link left out: coord's own order, newest sighting first.
    sort: sort ?? (older && !preset && slug === null ? "last_seen" : null),
    order: order ?? (older && !preset && slug === null ? "desc" : null),
  };
}

/** The address of a view. The default view is the bare path. */
export function dossierViewHref(view: DossierView): string {
  if (view.slug !== null) return dossierHref(view.slug);
  const qs = new URLSearchParams();
  const plain =
    view.tab === DEFAULT_VIEW.tab &&
    view.readiness.length === 0 &&
    view.sort === null &&
    view.order === null;
  // Without `tab`, any of the other keys reads as an older link.
  if (!plain) qs.set("tab", view.tab);
  if (view.seen !== DEFAULT_VIEW.seen) qs.set("seen", view.seen);
  if (view.q !== "") qs.set("q", view.q);
  for (const r of view.readiness) qs.append("readiness", r);
  if (view.sort !== null) qs.set("sort", view.sort);
  if (view.order !== null) qs.set("order", view.order);
  const text = qs.toString();
  return text === "" ? DOSSIERS_PATH : `${DOSSIERS_PATH}?${text}`;
}

/** The link to one dossier on `/admin/coord/dossiers`. */
export function dossierHref(slug: string): string {
  return `${DOSSIERS_PATH}?slug=${encodeURIComponent(slug)}`;
}
