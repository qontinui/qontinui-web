"use client";

/**
 * `GET /api/v1/operations/fleet/worktree-cap` — which devices carry a
 * per-device worktree-cap override, and the two writes that change that.
 *
 * Amendment A3 / Phase 4 of plan
 * `2026-09-18-coord-allocation-budgets-ignore-the-machine-they-gate`. The parse
 * and every rule about what a body means live in `./fleetWorktreeCap.ts`; this
 * file is the transport and the polling cadence, and nothing else.
 *
 * ## Why this polls at all, and why slowly
 *
 * Unlike a drain, a cap does NOT expire — coord has no deadline on it and no
 * sweeper, so nothing changes it but an operator action. A once-only read would
 * therefore be defensible. It polls anyway, for one reason: an operator is not
 * the only writer. Once A3's agent twin lands, an agent holding
 * `coord_fleet_set_worktree_cap` will be able to change the same value
 * (`decision_record/fleet-drain-agent-authority` extends agent parity to
 * exactly this class of control), so a console that read once would show a
 * number the fleet had already moved past. That tool is door (c) of A3 and is
 * not built yet; the cadence is chosen for the surface this console will live
 * on, not the one it lands into.
 *
 * The cadence is the drain's, and slower than fleet health's 10 s, because the
 * fact is coarser still: this page's own writes force an immediate refresh
 * (`refresh()` is handed to the control), so the poll only has to catch another
 * principal's action.
 *
 * ## Every failure lands on UNKNOWN, and the 404 is GUARANTEED for a while
 *
 * `GET /coord/fleet/worktree-cap` ships in the coord half of A3, and the three
 * pieces deploy independently and in a fixed order: the alembic revision first,
 * this console second, coord third. So there is a window — not a hypothetical
 * one — in which this route answers 404, and the honest reading of that is
 * exactly the reading of a timeout: **the cap state is unknown**. It is not "no
 * device is capped", which is what a `?? []` would have said, and it is not an
 * error banner either, because a console that shouts through a planned deploy
 * window teaches the operator to stop reading it.
 *
 * ## A 404 backs the poll off to a slow re-probe
 *
 * The "window" above did not stay a window: coord's half of A3
 * (qontinui-coord#2772) was closed unlanded on 2026-12-09 and its plan went
 * back to draft, so every 30 s tick of an open page was a guaranteed 404 that
 * still cost the web proxy a coord round trip (measured on prod 2026-12-21:
 * 120 of 120 polls answered 404 at ~535 ms each, finding c044ae04). A 404 is a
 * fact about the coord BUILD, which changes only on a deploy, so after one the
 * interval ticks are skipped until {@link FLEET_WORKTREE_CAP_ROUTE_ABSENT_REPROBE_MS}
 * has passed, and then the route is asked once more. The UNKNOWN reading stays
 * on screen throughout — skipping a tick does not change what is known. An
 * explicit `refresh()` (a write on this page) always asks at once. Any other
 * failure (5xx, timeout) keeps the normal cadence: those are transient.
 */

import { useCallback, useRef, useState } from "react";
import { httpBodyOf, httpStatusOf } from "@/components/admin/coord/httpStatus";
import {
  fetchFleetWorktreeCap,
  postFleetWorktreeCap,
  postFleetWorktreeCapClear,
  type FleetWriteAck,
} from "@/lib/api/operations/coordFleet";
import { COORD_DASHBOARD_POLL_OPTIONS } from "./coordPollError";
import { useSingleFlightPoll } from "./useSingleFlightPoll";
import {
  normalizeDeviceId,
  parseFleetWorktreeCap,
  type FleetWorktreeCapRead,
} from "./fleetWorktreeCap";

/** Poll cadence. Slow on purpose — see the module doc. */
export const FLEET_WORKTREE_CAP_POLL_MS = 30_000;

/**
 * After the route answers 404, how long interval ticks are skipped before it
 * is asked again. A 404 means this coord build has no such route; it can only
 * change on a coord deploy, and ten minutes is well inside how soon an
 * operator would look for a just-deployed control.
 */
export const FLEET_WORKTREE_CAP_ROUTE_ABSENT_REPROBE_MS = 10 * 60_000;

const LOADING: FleetWorktreeCapRead = { state: "loading" };

export interface UseFleetWorktreeCapResult {
  read: FleetWorktreeCapRead;
  /** Force a re-read. Wired to the control so a write is visible at once. */
  refresh: () => Promise<void>;
}

export function useFleetWorktreeCap(): UseFleetWorktreeCapResult {
  const [read, setRead] = useState<FleetWorktreeCapRead>(LOADING);
  // Epoch ms before which interval ticks skip the request because the route
  // answered 404 (see "A 404 backs the poll off"). 0 = ask normally.
  const routeAbsentUntilRef = useRef(0);
  // Set by an explicit `refresh()` and consumed by the next poll to START. A
  // flag rather than clearing the deadline: a refresh that arrives while a
  // tick is in flight runs as a trailing poll, and that in-flight tick's own
  // 404 would re-arm a cleared deadline before the trailing poll reads it.
  const forceNextRef = useRef(false);

  const poll = useCallback(async (isCurrent: () => boolean) => {
    const forced = forceNextRef.current;
    forceNextRef.current = false;
    if (!forced && Date.now() < routeAbsentUntilRef.current) return;
    // The re-probe deadline counts from when the request was SENT, so a slow
    // 404 does not push the re-probe one tick later.
    const startedAt = Date.now();
    let next: FleetWorktreeCapRead;
    try {
      next = parseFleetWorktreeCap(
        await fetchFleetWorktreeCap(COORD_DASHBOARD_POLL_OPTIONS)
      );
      routeAbsentUntilRef.current = 0;
    } catch (err) {
      const status = httpStatusOf(err);
      routeAbsentUntilRef.current =
        status === 404
          ? startedAt + FLEET_WORKTREE_CAP_ROUTE_ABSENT_REPROBE_MS
          : 0;
      if (status === 404) {
        next = {
          state: "unknown",
          reason:
            "Coord serves no per-device worktree-cap read on this deployment " +
            "(GET /coord/fleet/worktree-cap answered 404). Devices may still " +
            "carry a cap — this build simply cannot ask. Expected while coord " +
            "is a deploy behind this console.",
        };
      } else if (status !== null) {
        next = {
          state: "unknown",
          reason:
            `The worktree-cap read returned HTTP ${status}, so no ` +
            "device's cap could be determined from it.",
        };
      } else {
        // An unreadable 2xx body and a transport failure are the same UNKNOWN
        // to the operator; the body case keeps naming itself.
        const message =
          err instanceof SyntaxError
            ? `the worktree-cap read did not return valid JSON: ${err.message}`
            : err instanceof Error
              ? err.message
              : String(err);
        next = {
          state: "unknown",
          reason: `Coord's per-device worktree caps could not be read — ${message}`,
        };
      }
    }
    if (isCurrent()) setRead(next);
  }, []);

  const { refresh: pollNow } = useSingleFlightPoll(
    poll,
    FLEET_WORKTREE_CAP_POLL_MS
  );

  // An explicit refresh (this page's own write) always asks, backoff or not.
  const refresh = useCallback(() => {
    forceNextRef.current = true;
    return pollNow();
  }, [pollNow]);

  return { read, refresh };
}

/**
 * The outcome of a cap write, as the control renders it.
 *
 * `changed` is TRI-STATE, not a boolean: `"unknown"` is a success whose body
 * could not be read, which is a different fact from either outcome coord
 * reports. Without that arm a `json()` failure had to be defaulted to one of
 * them, and the sibling drain hook's default (`true`) is justified by what it
 * avoids claiming — "the reading that does not claim a no-op happened" — while
 * the CLEAR path then renders "Cap removed", which is the matching positive
 * claim about a response nobody read. A third value is the only way to render
 * that honestly.
 */
export type WorktreeCapWriteResult =
  | { ok: true; changed: boolean | "unknown" }
  | { ok: false; status: number | null; body: string };

/**
 * `POST /api/v1/operations/fleet/worktree-cap`.
 *
 * The body is assembled here from the three fields coord's request struct
 * declares and nothing else: that struct is `#[serde(deny_unknown_fields)]`, so
 * one hopeful extra key is a 422 for the whole write. `set_by` is deliberately
 * absent — coord stamps the author from the authenticated operator context, and
 * an audit trail with a client-asserted author is not an audit trail.
 */
export async function postWorktreeCap(input: {
  deviceId: string;
  maxWorktrees: number;
  reason: string;
}): Promise<WorktreeCapWriteResult> {
  return capWriteResult(() =>
    postFleetWorktreeCap({
      // Normalised, like the READ side keys its map. The ids on this page come
      // from several joins; one carrying surrounding whitespace would resolve
      // `capped` in the state line and then 422 on the write, which reads as coord
      // refusing an operator rather than as a local id that was never trimmed.
      device_id: normalizeDeviceId(input.deviceId),
      max_worktrees: input.maxWorktrees,
      reason: input.reason,
    })
  );
}

/**
 * `POST /api/v1/operations/fleet/worktree-cap/clear`. Coord requires a reason
 * here too: removing a cap is as much an operator decision as setting one.
 */
export async function postClearWorktreeCap(input: {
  deviceId: string;
  reason: string;
}): Promise<WorktreeCapWriteResult> {
  return capWriteResult(() =>
    postFleetWorktreeCapClear({
      device_id: normalizeDeviceId(input.deviceId),
      reason: input.reason,
    })
  );
}

/**
 * Map one cap write onto what the control renders. Takes the client call, not
 * a URL: the route lives in `coordFleet.ts` alone.
 */
async function capWriteResult(
  write: () => Promise<FleetWriteAck | null>
): Promise<WorktreeCapWriteResult> {
  let payload: FleetWriteAck | null;
  try {
    payload = await write();
  } catch (err) {
    const status = httpStatusOf(err);
    if (status !== null) {
      // The response TEXT, not just the status. Route-missing,
      // `device_not_in_tenant`, `admin_required` and `schema_pending` are four
      // different remediations that render identically without it.
      return { ok: false, status, body: httpBodyOf(err) ?? "" };
    }
    return {
      ok: false,
      status: null,
      body: err instanceof Error ? err.message : String(err),
    };
  }
  // Coord reports `changed: false` for a request that altered nothing — a
  // clear of a device that carried no cap, or a re-set of the same number.
  // Passed through rather than dressed up as a change, so the operator can
  // tell "I set it" from "it was already that".
  //
  // A success with an unreadable body (`null`) still SUCCEEDED — the write
  // landed — but which of coord's two outcomes it was is UNKNOWN, and
  // `"unknown"` is how the control is told so. Defaulting to either boolean
  // would make the toast assert something no code here observed
  // [policy: verification-and-evidence unknown-must-not-render-as-a-default].
  const changed: boolean | "unknown" =
    payload !== null && typeof payload.changed === "boolean"
      ? payload.changed
      : "unknown";
  return { ok: true, changed };
}
