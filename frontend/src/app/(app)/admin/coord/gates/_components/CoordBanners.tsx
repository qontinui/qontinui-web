/**
 * What the page says about coord itself: it is reconnecting, or it is down.
 *
 * A coord rolling deploy causes a seconds-long leader failover during which a
 * coord read can time out. The backend then serves the last-known-good envelope
 * flagged `coord_reconnecting` (the reads aren't leader-gated, so the data is
 * still valid), and the hint here sits OVER the live data. The "unavailable"
 * banner is for a true cold-start outage only. So a deploy never blanks the page
 * or requires a manual Refresh.
 */

import { RefreshCw } from "lucide-react";
import type { DevOverview } from "@/services/admin-dev-service";
import { LABEL_TICK_MS, isoAgoLabel, useClock } from "../../_shared/agoClock";
import { isCoordDown } from "../gatesList";
import { LiveRegion } from "./LiveRegion";

/** The ticking age of a kept copy, or the words for a stamp that cannot be read. */
function KeptAge({ iso }: { iso: string | null | undefined }) {
  const age = isoAgoLabel(iso, useClock(LABEL_TICK_MS));
  return <>{age ? `from ${age}` : "of unknown age"}</>;
}

/** One live region for both banners, mounted whether or not either shows, so
 *  their appearance is announced. */
export function CoordBanners({
  overview,
  autoRefresh,
  pollRereadsKept,
}: {
  overview: DevOverview | null;
  autoRefresh: boolean;
  /** Whether the list poll will re-read a kept page by itself. */
  pollRereadsKept: boolean;
}) {
  const coordDown = isCoordDown(overview);
  return (
    <LiveRegion
      testId="gates-coord-banners"
      className="flex flex-col gap-4 empty:mb-0"
    >
      {/* ---- Reconnecting hint (stale-while-revalidate over live data) ---- */}
      {overview?.coord_reconnecting && (
        <div
          className={
            // Amber promises the state clears itself (console guide R3):
            // only while the poll will re-read the kept page. Otherwise
            // calm, and the ask is in the words.
            pollRereadsKept
              ? "flex items-center gap-2 rounded-md border border-amber-500/30 bg-amber-500/5 px-3 py-1.5 text-xs text-amber-700 dark:text-amber-400"
              : "flex items-center gap-2 rounded-md border border-border bg-muted/30 px-3 py-1.5 text-xs text-muted-foreground"
          }
          data-testid="gates-coord-reconnecting"
          data-recovers={pollRereadsKept ? "auto" : "manual"}
        >
          {/* Only the list poll re-reads a kept page: the spinner, the
                "reconnecting" lead and the promise appear only while it
                runs; otherwise the notice names the control that re-reads
                it (Refresh from the newest renders only while Auto is on). */}
          <RefreshCw
            className={`h-3.5 w-3.5 shrink-0${pollRereadsKept ? " animate-spin" : ""}`}
          />
          <span>
            {pollRereadsKept
              ? "Reconnecting to coord"
              : "Coord was unreachable"}{" "}
            — showing data{" "}
            {/* Only a kept read's own stamp dates the notice; an absent or
                  unreadable one is an unknown age, never the newest read's
                  time. */}
            <KeptAge iso={overview?.last_good_generated_at} />.{" "}
            {pollRereadsKept
              ? "This recovers automatically."
              : !autoRefresh
                ? "Refresh to re-read it."
                : "Refresh from the newest to re-read it."}
          </span>
        </div>
      )}

      {/* ---- coord-unavailable banner (cold-start outage: empty envelope).
           It owns the state: no skew notice, no "No gates match". ---- */}
      {coordDown && overview && (
        <div
          className={
            // Amber only while the poll will retry by itself (console
            // guide R3); otherwise calm, with the ask in the words.
            pollRereadsKept
              ? "rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-700 dark:text-amber-400"
              : "rounded-md border border-border bg-muted/30 px-3 py-2 text-sm text-muted-foreground"
          }
          data-testid="gates-coord-unavailable"
          data-recovers={pollRereadsKept ? "auto" : "manual"}
        >
          coord is currently unavailable ({overview.coord_error}) — showing no
          gates or rollout state.{" "}
          {pollRereadsKept ? "Retrying automatically." : "Retry with Refresh."}
        </div>
      )}
    </LiveRegion>
  );
}
