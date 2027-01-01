import { Button } from "@/components/ui/button";
import { LABEL_TICK_MS, isoAgoLabel, useClock } from "../../_shared/agoClock";
import type { ChipCount, GatesView } from "../gatesList";

/**
 * The Needs-operator chip with its server count, and the muted approvals. The
 * chip's view is coord's `needs_me` set, loaded whole, oldest first.
 */
export function NeedsOperatorChips({
  view,
  chip,
  mutedChip,
  onView,
}: {
  view: GatesView;
  chip: ChipCount;
  mutedChip: ChipCount;
  onView: (v: GatesView) => void;
}) {
  const now = useClock(LABEL_TICK_MS);
  const active = view === "needs-operator";
  return (
    <div
      className="flex flex-wrap items-center gap-3"
      data-testid="gates-chip-row"
    >
      <Button
        variant={active ? "default" : "outline"}
        size="sm"
        aria-pressed={active}
        onClick={() => onView(active ? "all" : "needs-operator")}
        data-testid="gates-chip-needs-operator"
        title="Open operator-approval gates waiting on a person — the same set as Home's “Needs you”"
      >
        Needs operator
        <span
          className="ml-2 tabular-nums font-mono"
          data-testid="gates-chip-count"
        >
          {chip.count === null ? <span aria-hidden="true">–</span> : chip.count}
          {chip.count !== null && chip.stale && (
            <span
              data-testid="gates-chip-count-stale"
              title={`kept from ${isoAgoLabel(chip.keptFrom, now) || "an unknown time"}, coord reconnecting`}
            >
              *
            </span>
          )}
        </span>
        {/* The dash is a glyph; its meaning is said in words. */}
        {chip.count === null && (
          <span className="sr-only" data-testid="gates-chip-count-unknown">
            , count unknown
          </span>
        )}
      </Button>
      {/* Hidden only for a COUNTED zero: a count the read could not make is
          UNKNOWN, and the view stays one click away with the count said so. */}
      {mutedChip.count !== 0 && (
        <Button
          variant="link"
          size="sm"
          className="h-auto p-0 text-xs"
          aria-pressed={view === "muted-approvals"}
          onClick={() =>
            onView(view === "muted-approvals" ? "all" : "muted-approvals")
          }
          data-testid="gates-muted-approvals-link"
          title={
            mutedChip.count === null
              ? "The muted count could not be read"
              : mutedChip.stale
                ? `kept from ${isoAgoLabel(mutedChip.keptFrom, now) || "an unknown time"}, coord reconnecting`
                : undefined
          }
        >
          {mutedChip.count === null
            ? "Muted approvals (count unknown)"
            : `${mutedChip.count}${mutedChip.stale ? "*" : ""} muted ${
                mutedChip.count === 1 ? "approval" : "approvals"
              }`}
        </Button>
      )}
    </div>
  );
}
