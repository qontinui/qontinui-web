"use client";

/**
 * `GET /api/v1/operations/fleet/dispatch-roles` and the one write that changes
 * a machine's role, `PUT /api/v1/operations/fleet/dispatch-role`.
 *
 * Plan `2026-10-02-fleet-machine-roles-workhorse-bench-ci-node` Phase 6
 * (minimal). Transport and polling only; every rule about what a body means
 * is in `./fleetDispatchRoles.ts`, and for GitHub's labels in
 * `./roleRoutingLabels.ts`. Same shape as `useFleetDrain.ts`, and for
 * the same reason every failure — including the 404 of a coord a deploy
 * behind this console — is UNKNOWN, never "every machine unassigned".
 *
 * Polls slowly: a role changes only by an operator's action (it never expires,
 * unlike a drain), so the poll exists to catch another operator's write and
 * the drain half of each lane's state. The panel's own write forces a re-read.
 */

import { useCallback, useRef, useState } from "react";
import { httpBodyOf, httpStatusOf } from "@/components/admin/coord/httpStatus";
import {
  fetchFleetDispatchRoles,
  putFleetDispatchRole,
  type DispatchRoleRequest,
  type FleetWriteAck,
} from "@/lib/api/operations/coordFleet";
import { COORD_DASHBOARD_POLL_OPTIONS } from "./coordPollError";
import { servedAsOfMs } from "./servedAsOf";
import { useSingleFlightPoll } from "./useSingleFlightPoll";
import {
  describeCiNodeRepublish,
  parseCiNodeRepublish,
  parseDispatchRoles,
  parseEffectsNotApplied,
  reconcileNotApplied,
  type DispatchRole,
  type DispatchRolesRead,
  type EffectNotApplied,
} from "./fleetDispatchRoles";
import {
  parseRoutingLabels,
  type RoutingLabelsAnswer,
} from "./roleRoutingLabels";

export const FLEET_DISPATCH_ROLES_POLL_MS = 30_000;

const LOADING: DispatchRolesRead = { state: "loading" };

export interface UseFleetDispatchRolesResult {
  read: DispatchRolesRead;
  /**
   * When the last `known` read was true, or `null` before there has been one:
   * coord's own `as_of` on the body (`dispatch_role_routes.rs`
   * `DispatchRolesResponse`), else the moment the answer arrived
   * (`servedAsOfMs`). The presentation lens's provenance chip dates the roles
   * by it (plan `2026-10-23-console-presentation-spaces` Phase 7). An
   * `unknown` read never moves it.
   */
  asOfMs: number | null;
  refresh: () => Promise<void>;
  /**
   * The read as the latest poll left it — current as soon as `refresh()`
   * resolves, before React has rendered it (a caller deciding something
   * from the re-read it just awaited reads this, not `read`).
   */
  latestRead?: () => DispatchRolesRead;
}

export function useFleetDispatchRoles(): UseFleetDispatchRolesResult {
  const [read, setRead] = useState<DispatchRolesRead>(LOADING);
  const [asOfMs, setAsOfMs] = useState<number | null>(null);
  const latest = useRef<DispatchRolesRead>(LOADING);

  const poll = useCallback(async (isCurrent: () => boolean) => {
    let next: DispatchRolesRead;
    // When this answer was true; read only if it parses `known`.
    let answeredAsOf: number | null = null;
    try {
      const body = await fetchFleetDispatchRoles(COORD_DASHBOARD_POLL_OPTIONS);
      answeredAsOf = servedAsOfMs(body, Date.now());
      next = parseDispatchRoles(body);
    } catch (err) {
      const status = httpStatusOf(err);
      if (status === 404) {
        next = {
          state: "unknown",
          reason:
            "Coord serves no dispatch-role read on this deployment " +
            "(GET /coord/fleet/dispatch-roles answered 404). Roles may still " +
            "be set — this build cannot ask. Expected while coord is a deploy " +
            "behind this console.",
        };
      } else if (status !== null) {
        next = {
          state: "unknown",
          reason:
            `The dispatch-role read returned HTTP ${status}, so no ` +
            "machine's role could be determined from it.",
        };
      } else {
        const message =
          err instanceof SyntaxError
            ? `the dispatch-role read did not return valid JSON: ${err.message}`
            : err instanceof Error
              ? err.message
              : String(err);
        next = {
          state: "unknown",
          reason: `Coord's dispatch roles could not be read — ${message}`,
        };
      }
    }
    if (!isCurrent()) return;
    latest.current = next;
    setRead(next);
    if (next.state === "known" && answeredAsOf !== null) {
      setAsOfMs(answeredAsOf);
    }
  }, []);

  const { refresh } = useSingleFlightPoll(poll, FLEET_DISPATCH_ROLES_POLL_MS);
  const latestRead = useCallback(() => latest.current, []);
  return { read, asOfMs, refresh, latestRead };
}

export type RoleWriteResult =
  | {
      ok: true;
      /** Coord's `changed`: `false` when the machine already had this role. */
      changed: boolean;
      /**
       * Coord's `live_sessions_on_machine`: a count, `"unknown"` when coord
       * served `null` (not measured — a CI-host write, or an unreadable count;
       * never 0), or `undefined` when the field was not served.
       */
      liveSessions: number | "unknown" | undefined;
      /**
       * Coord's `effects_not_applied` — what this build of coord did NOT do
       * for the change. `null` when not served (never read as "none").
       */
      notApplied: EffectNotApplied[] | null;
      /**
       * Coord's `github_routing_labels` — what the change does to GitHub's
       * routing labels. An absent field and `null` are different answers.
       */
      routingLabels: RoutingLabelsAnswer;
      /**
       * What the operator must read about this backend's re-publish of the
       * runner's CI-node switch (`ci_node_republish`), or `null`.
       */
      ciNodeRepublishNote: string | null;
    }
  | { ok: false; status: number | null; body: string };

/**
 * `PUT /api/v1/operations/fleet/dispatch-role`. Exactly one of `deviceId` /
 * `ciHostName` names the machine; no author field — coord stamps it.
 */
export async function putDispatchRole(input: {
  deviceId?: string | null;
  ciHostName?: string | null;
  role: DispatchRole;
  reason: string;
  force: boolean;
}): Promise<RoleWriteResult> {
  const body: DispatchRoleRequest = {
    dispatch_role: input.role,
    reason: input.reason,
    force: input.force,
  };
  if (input.deviceId) body.device_id = input.deviceId;
  else body.ci_host_name = input.ciHostName;
  // Never auto-retried (`putFleetDispatchRole`: `maxRetries: 0`) — a retry
  // after a lost-but-committed first attempt would report "nothing changed"
  // for a change this operator just made. A 5xx reaches here, and the caller
  // re-reads instead.
  let payload: FleetWriteAck | null;
  try {
    payload = await putFleetDispatchRole(body);
  } catch (err) {
    const status = httpStatusOf(err);
    if (status !== null) {
      return { ok: false, status, body: httpBodyOf(err) ?? "" };
    }
    return {
      ok: false,
      status: null,
      body: err instanceof Error ? err.message : String(err),
    };
  }
  // A success with an unreadable body (`null`) still succeeded; `changed`
  // stays true, the reading that does not claim a no-op happened.
  let changed = true;
  let liveSessions: number | "unknown" | undefined = undefined;
  let notApplied: EffectNotApplied[] | null = null;
  let ciNodeRepublishNote: string | null = null;
  if (payload !== null && typeof payload === "object") {
    if (typeof payload.changed === "boolean") changed = payload.changed;
    if (typeof payload.live_sessions_on_machine === "number")
      liveSessions = payload.live_sessions_on_machine;
    else if ("live_sessions_on_machine" in payload)
      // `null` (or a shape we do not know) is NOT MEASURED — never 0.
      liveSessions = "unknown";
    const republish = parseCiNodeRepublish(
      (payload as Record<string, unknown>).ci_node_republish
    );
    notApplied = reconcileNotApplied(
      parseEffectsNotApplied(payload.effects_not_applied),
      republish
    );
    ciNodeRepublishNote = describeCiNodeRepublish(republish);
  }
  return {
    ok: true,
    changed,
    liveSessions,
    notApplied,
    routingLabels: parseRoutingLabels(payload),
    ciNodeRepublishNote,
  };
}
