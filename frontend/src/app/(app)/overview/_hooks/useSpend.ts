"use client";

/**
 * Everything the provider-reported spend sections read. Each read reports
 * `loading`, `error` or its data on its own, so one failing never blanks the
 * others (or the Costs ledger above them), and no failure is shown as an
 * empty — let alone a $0 — project.
 *
 * Nothing is read while `hold` is true — the active-project header comes from
 * the project list, and an earlier read could answer for the wrong project.
 * `projectId` re-runs every read from scratch when the project changes;
 * `refreshToken` re-runs them in place after a write on the Costs page,
 * since the spend figures read the same ledger.
 */

import { useEffect, useRef } from "react";
import {
  useOverviewPin,
  usePinnedState,
} from "@/components/overview/view-context";
import type { ProjectPin } from "@/services/http-client";
import {
  fetchRenewals,
  fetchSpendSummary,
  type Renewal,
  type SpendSummary,
} from "../_lib/spend-api";

export type Loadable<T> =
  | { state: "loading" }
  | { state: "error"; message: string }
  /** `refreshing`: a re-read (another breakdown, a ledger write) is in
   *  flight and `data` is the previous answer, kept on screen until the new
   *  one lands. Never set across a project change. */
  | { state: "ready"; data: T; refreshing?: boolean };

export type BreakdownBy = "scope" | "sku";

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * One read. A re-read for the SAME project keeps the previous answer on
 * screen (marked `refreshing`) instead of blanking to a skeleton; a change of
 * `resetKey` (the project) starts from loading, so one project's figures are
 * never shown under another's name. A failed re-read replaces the old answer
 * with the failure — stale figures are not passed off as the new ones.
 */
function useLoad<T>(
  load: () => Promise<T>,
  deps: readonly unknown[],
  hold: boolean,
  resetKey: unknown,
  pin: ProjectPin | undefined
): Loadable<T> {
  const [value, setValue] = usePinnedState<Loadable<T>>(pin, {
    state: "loading",
  });
  const lastResetKey = useRef<unknown>(resetKey);
  useEffect(() => {
    const sameProject = Object.is(lastResetKey.current, resetKey);
    lastResetKey.current = resetKey;
    // A project change drops the old project's answer at once — even while
    // reads are held — so it is never shown under the new project's name.
    if (!sameProject) setValue({ state: "loading" });
    if (hold) return;
    let live = true;
    setValue((prev) =>
      sameProject && prev.state === "ready"
        ? { ...prev, refreshing: true }
        : { state: "loading" }
    );
    load().then(
      (data) => live && setValue({ state: "ready", data }),
      (err: unknown) =>
        live && setValue({ state: "error", message: message(err) })
    );
    return () => {
      live = false;
    };
    // `load` is rebuilt every render; `deps` names what it reads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, resetKey, hold, pin, setValue]);
  return value;
}

export function useSpend({
  projectId,
  hold,
  refreshToken,
  breakdownBy,
  breakdownVendor,
}: {
  projectId: string | null;
  hold: boolean;
  refreshToken: number;
  breakdownBy: BreakdownBy;
  breakdownVendor: string | null;
}) {
  const pin = useOverviewPin();
  const summary = useLoad<SpendSummary>(
    () => fetchSpendSummary({ groupBy: "day" }, { pin }),
    [refreshToken],
    hold,
    projectId,
    pin
  );
  const breakdown = useLoad<SpendSummary>(
    () =>
      fetchSpendSummary(
        { groupBy: breakdownBy, vendor: breakdownVendor },
        { pin }
      ),
    [refreshToken, breakdownBy, breakdownVendor],
    hold,
    projectId,
    pin
  );
  const renewals = useLoad<Renewal[]>(
    () => fetchRenewals(60, { pin }),
    [refreshToken],
    hold,
    projectId,
    pin
  );
  return { summary, breakdown, renewals };
}
