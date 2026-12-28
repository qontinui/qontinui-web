"use client";

/**
 * A report's stops, newest first, with the ones an editor has withdrawn kept
 * visible as history (a withdrawn stop is hidden from the timeline, never
 * deleted). An editor can withdraw a stop with a reason, or restore a
 * withdrawn one; both name the stop's own version, so a peer's change in
 * between is a conflict, never an overwrite.
 */

import { useEffect, useRef, useState } from "react";
import { useUIComponent } from "@qontinui/ui-bridge/react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { LoadFailure } from "@/components/overview/LoadFailure";
import { isWithheld, Served } from "@/components/overview/blocks/served";
import { EditGate } from "@/components/overview/editing/permissions";
import { useFocusAfterRender } from "@/components/overview/editing/focus";
import {
  useResourceList,
  type SaveResult,
} from "@/components/overview/editing/useResource";
import {
  MAX_WITHDRAWN_REASON,
  STOP_LIST_LIMIT,
  type SnapshotRecord,
} from "../_lib/reports";
import { stopDate } from "../_lib/timeline";

type Patch = { withdrawn: boolean; withdrawn_reason?: string };
type Change = (
  stop: SnapshotRecord,
  patch: Patch
) => Promise<SaveResult<SnapshotRecord>>;

/** A stop's name inside a sentence or a control's name: its label, or its
 *  number when the label is withheld (so each stop's controls stay distinct). */
function stopName(stop: SnapshotRecord): string {
  return isWithheld(stop.label) ? `stop ${stop.seq}` : stop.label;
}

/** What a failed or conflicting change says, or null when it succeeded. */
function outcomeText(result: SaveResult<SnapshotRecord>): string | null {
  if (result.ok) return null;
  if ("conflict" in result)
    return "Somebody changed this stop since you opened it, so nothing was changed. Its current state is shown.";
  return result.error;
}

/**
 * The controls on one stop, and the same two changes as an automated walk
 * drives them. Rendered only inside `EditGate`, so a reader who may not edit
 * has neither; both actions are declared `write`.
 */
function StopControls({
  stop,
  change,
  uiBridgeId,
}: {
  stop: SnapshotRecord;
  change: Change;
  uiBridgeId: string;
}) {
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const noticeRef = useRef<HTMLParagraphElement>(null);
  // The one button that opens the form or restores: the same element in both
  // states, so focus stays on it when a change flips the stop's state.
  const actionRef = useRef<HTMLButtonElement>(null);
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  const focusAfterRender = useFocusAfterRender();
  const latest = useRef(stop);
  useEffect(() => {
    latest.current = stop;
  }, [stop]);

  useEffect(() => {
    if (asking) reasonRef.current?.focus();
  }, [asking]);

  const tooLong = reason.trim().length > MAX_WITHDRAWN_REASON;

  const run = async (patch: Patch): Promise<boolean> => {
    if ((patch.withdrawn_reason?.length ?? 0) > MAX_WITHDRAWN_REASON) {
      setNotice(
        `Keep the reason to ${MAX_WITHDRAWN_REASON} characters or fewer.`
      );
      focusAfterRender(noticeRef);
      return false;
    }
    setBusy(true);
    setNotice(null);
    try {
      const result = await change(latest.current, patch);
      const problem = outcomeText(result);
      if (problem) {
        setNotice(problem);
        focusAfterRender(noticeRef);
        return false;
      }
      setAsking(false);
      setReason("");
      focusAfterRender(actionRef);
      return true;
    } finally {
      setBusy(false);
    }
  };

  useUIComponent({
    id: `${uiBridgeId}.actions`,
    name: `Stop ${stop.seq}`,
    description: "Withdraws this stop from the timeline, or restores it",
    actions: [
      {
        id: "withdraw",
        label: "Withdraw this stop",
        description:
          "Take the stop off the timeline; params.reason says why, and everyone who can read the report sees it",
        effect: "write" as const,
        handler: async (params?: unknown) => {
          const text = (params as { reason?: unknown } | undefined)?.reason;
          if (typeof text !== "string" || !text.trim()) return false;
          return run({ withdrawn: true, withdrawn_reason: text.trim() });
        },
      },
      {
        id: "restore",
        label: "Restore this stop",
        description: "Show a withdrawn stop to readers again",
        effect: "write" as const,
        handler: () => run({ withdrawn: false }),
      },
    ],
  });

  return (
    <div className="mt-2 space-y-2">
      {asking && !stop.withdrawn ? (
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (reason.trim())
              void run({ withdrawn: true, withdrawn_reason: reason.trim() });
          }}
        >
          <label
            className="block text-sm text-muted-foreground"
            htmlFor={`${uiBridgeId}.reason`}
          >
            Why is {stopName(stop)} being withdrawn?
          </label>
          <p
            id={`${uiBridgeId}.reason-help`}
            className="text-xs text-muted-foreground"
          >
            Everyone who can read this report sees the reason.
          </p>
          <Textarea
            ref={reasonRef}
            id={`${uiBridgeId}.reason`}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            rows={2}
            maxLength={MAX_WITHDRAWN_REASON}
            aria-describedby={`${uiBridgeId}.reason-help ${uiBridgeId}.reason-count`}
            aria-invalid={tooLong}
            data-ui-bridge-id={`${uiBridgeId}.reason`}
          />
          <p
            id={`${uiBridgeId}.reason-count`}
            className={
              tooLong
                ? "text-xs text-destructive"
                : "text-xs text-muted-foreground"
            }
            data-ui-bridge-id={`${uiBridgeId}.reason-count`}
          >
            {tooLong
              ? `Too long: keep it to ${MAX_WITHDRAWN_REASON} characters or fewer (${reason.trim().length} now).`
              : `${reason.trim().length} of ${MAX_WITHDRAWN_REASON} characters`}
          </p>
          <div className="flex gap-2">
            <Button
              size="sm"
              type="submit"
              disabled={busy || !reason.trim() || tooLong}
              aria-label={`Confirm withdrawing ${stopName(stop)}`}
              data-ui-bridge-id={`${uiBridgeId}.withdraw-confirm`}
            >
              {busy ? "Withdrawing…" : "Withdraw"}
            </Button>
            <Button
              size="sm"
              type="button"
              variant="ghost"
              disabled={busy}
              aria-label={`Cancel withdrawing ${stopName(stop)}`}
              onClick={() => {
                setAsking(false);
                focusAfterRender(actionRef);
              }}
              data-ui-bridge-id={`${uiBridgeId}.withdraw-cancel`}
            >
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <Button
          ref={actionRef}
          size="sm"
          variant="outline"
          disabled={busy}
          aria-label={`${stop.withdrawn ? "Restore" : "Withdraw"} this stop: ${stopName(stop)}`}
          onClick={() =>
            stop.withdrawn ? void run({ withdrawn: false }) : setAsking(true)
          }
          data-ui-bridge-id={`${uiBridgeId}.${stop.withdrawn ? "restore" : "withdraw"}`}
        >
          {stop.withdrawn
            ? busy
              ? "Restoring…"
              : "Restore this stop"
            : "Withdraw this stop"}
        </Button>
      )}
      {notice && (
        <p
          ref={noticeRef}
          tabIndex={-1}
          role="alert"
          className="text-sm text-destructive focus:outline-none"
          data-ui-bridge-id={`${uiBridgeId}.notice`}
        >
          {notice}
        </p>
      )}
    </div>
  );
}

export function ReportStops({
  reportId,
  hold,
  projectId,
  onChanged,
  uiBridgeId,
}: {
  reportId: string;
  hold: boolean;
  projectId: string | null;
  /** A stop was withdrawn or restored, here or by somebody else: the timeline above must read again. */
  onChanged: () => void;
  uiBridgeId: string;
}) {
  const { list, update } = useResourceList<SnapshotRecord>("report-snapshots", {
    params: { report_id: reportId },
    hold,
    reloadKey: projectId,
  });
  const change: Change = async (stop, patch) => {
    const result = await update(stop, patch);
    // A conflict means somebody else changed the stop: the timeline is as
    // stale as this list was.
    if (result.ok || "conflict" in result) onChanged();
    return result;
  };

  return (
    <section
      aria-labelledby={`${uiBridgeId}-heading`}
      className="space-y-3"
      data-ui-bridge-id={uiBridgeId}
    >
      <h2
        id={`${uiBridgeId}-heading`}
        className="font-[family-name:var(--font-overview-serif)] text-lg text-foreground"
      >
        Stops
      </h2>
      {list.state === "loading" && (
        <p className="text-sm text-muted-foreground">Loading the stops…</p>
      )}
      {list.state === "error" && (
        <LoadFailure
          what="the stops"
          message={list.message}
          httpStatus={list.status}
          announce={false}
          uiBridgeId={`${uiBridgeId}.error`}
        />
      )}
      {list.state === "ready" && list.degraded && (
        <LoadFailure
          what="the stops"
          message={list.degraded}
          announce={false}
          uiBridgeId={`${uiBridgeId}.degraded`}
        />
      )}
      {list.state === "ready" && list.withheld && (
        <p
          className="text-sm text-muted-foreground"
          role="status"
          data-ui-bridge-id={`${uiBridgeId}.withheld`}
        >
          Some stops are not shared with you, so this list is not complete.
        </p>
      )}
      {list.state === "ready" && list.items.length >= STOP_LIST_LIMIT && (
        <p
          className="text-sm text-muted-foreground"
          role="status"
          data-ui-bridge-id={`${uiBridgeId}.cut-off`}
        >
          This list stops at {STOP_LIST_LIMIT} stops, counted from the oldest.
          Any newer ones are not shown.
        </p>
      )}
      {list.state === "ready" && !list.degraded && list.items.length === 0 && (
        <p
          className="text-sm text-muted-foreground"
          data-ui-bridge-id={`${uiBridgeId}.empty`}
        >
          This report has no stops yet.
        </p>
      )}
      {list.state === "ready" && !list.degraded && list.items.length > 0 && (
        <ol
          className="divide-y divide-border rounded-md border border-border"
          data-ui-bridge-id={`${uiBridgeId}.list`}
        >
          {[...list.items].reverse().map((stop) => (
            <li key={stop.id} className="px-4 py-3 text-sm">
              <p className="font-medium text-foreground">
                <Served text={stop.label} />
                {stop.withdrawn && (
                  <span className="ml-2 text-xs font-normal text-muted-foreground">
                    (withdrawn)
                  </span>
                )}
              </p>
              <p className="text-muted-foreground">
                {stopDate(stop.as_of)} · <Served text={stop.method_label} />
              </p>
              {stop.withdrawn && (
                <p className="text-muted-foreground">
                  {stop.withdrawn_reason && !isWithheld(stop.withdrawn_reason)
                    ? `Withdrawn because: ${stop.withdrawn_reason}`
                    : "Withdrawn; the reason is not shown."}
                </p>
              )}
              <EditGate resource="report_snapshots">
                <StopControls
                  stop={stop}
                  change={change}
                  uiBridgeId={`${uiBridgeId}.stop-${stop.seq}`}
                />
              </EditGate>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
