import type { ComponentProps, ReactNode } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AWAITING_REASON } from "../_hooks/useActedGates";
import { idStartsWith, shortId, type LinkedReading } from "../gatesList";
import { GatesTable } from "./GatesTable";

/**
 * The Linked gate's one-line status for the page's live region: its head, and
 * when a poll confirmed nothing, that it may be out of date (the panel says
 * that in its own paragraph, so the visible head leaves it out).
 */
export function linkedStatusText(reading: LinkedReading, id: string): string {
  const head = linkedHeadText(reading, id);
  return reading.kind === "found" && reading.stale
    ? `${head} (may be out of date)`
    : head;
}

/** What the Linked gate's head says, as plain text. */
function linkedHeadText(reading: LinkedReading, id: string): string {
  switch (reading.kind) {
    case "loading":
      return `Looking up gate ${id}…`;
    case "not-found":
      return `No gate ${id} in this tenant`;
    case "coord-unavailable":
      return `Coord is unavailable; gate ${id} could not be looked up`;
    case "unsupported":
      return "This server cannot look up a gate by id yet";
    case "timeout":
      return "Gate lookup timed out";
    case "failed":
      return "Gate lookup failed";
    case "malformed":
      return `${id} is not a gate id, so this link cannot name a gate`;
    case "found": {
      const rows = reading.rows.filter((g) => idStartsWith(g.gate_id, id));
      return rows.length === 1
        ? `Linked gate ${shortId(rows[0]?.gate_id ?? id)}`
        : `${rows.length} gates start with ${id}`;
    }
  }
}

/**
 * The gate a `?gate=<id>` link names (a full id, or 8 or more hex digits of
 * one), pinned under the title whatever the filters. While its last read was
 * not fresh it stays on screen and its decisions are withheld.
 */
export function LinkedGate({
  id,
  reading,
  onClose,
  onActed,
  rowActionsDisabledReason,
  clearanceRules,
}: {
  id: string;
  reading: LinkedReading;
  onClose: () => void;
  onActed: (gateId: string) => void;
  rowActionsDisabledReason: (gateId: string) => string | undefined;
  clearanceRules: ComponentProps<typeof GatesTable>["clearanceRules"];
}) {
  const head = (text: ReactNode, testid: string) => (
    <div className="flex items-center gap-2 text-sm" data-testid={testid}>
      {/* Exposed, so the section says why it is there to a screen reader
          browsing it; the page's gates-linked-status region announces the
          change (browse mode reads the sentence twice, the lesser cost). */}
      <span>{text}</span>
      <Button
        variant="ghost"
        size="sm"
        className="ml-auto h-6 px-2"
        onClick={onClose}
        data-testid="gates-linked-close"
        title="Close the linked gate"
      >
        <X className="h-3.5 w-3.5" />
      </Button>
    </div>
  );
  let body: ReactNode;
  const text = linkedHeadText(reading, id);
  switch (reading.kind) {
    case "loading":
      body = head(text, "gates-linked-loading");
      break;
    case "not-found":
      body = head(text, "gates-linked-not-found");
      break;
    case "coord-unavailable":
    case "unsupported":
    case "timeout":
    case "failed":
      body = head(text, "gates-linked-unknown");
      break;
    case "malformed":
      body = head(text, "gates-linked-malformed");
      break;
    case "found": {
      const rows = reading.rows.filter((g) => idStartsWith(g.gate_id, id));
      body = (
        <div className="space-y-2">
          {head(text, "gates-linked-head")}
          {reading.stale && (
            <div
              className="text-xs text-amber-700 dark:text-amber-400"
              data-testid="gates-linked-stale"
            >
              This may be out of date: the last read of this gate was not fresh.
              Decisions wait for a fresh read.
            </div>
          )}
          <GatesTable
            gates={rows}
            mode="pinned"
            onActed={onActed}
            clearanceRules={clearanceRules}
            actionsDisabledReason={reading.stale ? AWAITING_REASON : undefined}
            rowActionsDisabledReason={rowActionsDisabledReason}
          />
        </div>
      );
      break;
    }
  }
  return (
    <section
      className="rounded-md border border-primary/40 bg-primary/5 px-3 py-2"
      data-testid="gates-linked"
      aria-label="Linked gate"
    >
      {body}
    </section>
  );
}
