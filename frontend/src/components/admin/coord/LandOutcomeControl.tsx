"use client";

/**
 * LandOutcomeControl — an operator says whether a landed change worked.
 *
 * Plan
 * `2026-12-27-observer-verdicts-are-not-kept-beside-the-real-user-outcomes-that-could-test-them`
 * D5. It sits in a landed row's expanded detail on `/admin/coord/lands` and
 * answers two questions of that page:
 *
 * - `lands.operator.5`: this one is broken: how do I say so, and what happens next
 * - `lands.operator.6`: was my report recorded, and can I take it back
 *
 * It never asks for a report, and it shows only what this page itself sent since
 * it was opened. coord serves no stored report, so none may appear here, nor any
 * sign that one exists.
 */

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { httpBodyOf, httpStatusOf } from "@/components/admin/coord/httpStatus";
import { useAuth } from "@/contexts/auth-context";
import { useTenant } from "@/contexts/tenant-context";
import {
  reportLandOutcome,
  type LandOutcome,
  type LandedChange,
} from "@/lib/api/operations/coordDelivery";
import { isActiveTenantCoordAdmin } from "@/lib/coord-admin";

type Answer = Exclude<LandOutcome, "withdrawn">;

const ANSWER_LABEL: Record<Answer, string> = {
  failed: "This did not work",
  held: "This works",
};

interface SendFailure {
  /** The server said nothing was kept, rather than leaving it unknown. */
  certain: boolean;
  reason: string;
}

/** What this page sent about one change, and what came back. */
interface ReportState {
  /** The report known to be recorded and not taken back. */
  standing: Answer | null;
  /** What was sent last. */
  last: LandOutcome;
  phase: "sending" | "recorded" | "failed";
  failure?: SendFailure;
}

export interface LandOutcomeReports {
  get: (key: string) => ReportState | undefined;
  send: (
    key: string,
    change: LandedChange,
    outcome: LandOutcome,
    tenant: string | null
  ) => Promise<void>;
}

/** The refusals coord answers, in the page's words. Each kept nothing. */
function refusalReason(status: number, body: string | null): string | null {
  switch (status) {
    case 401:
      return "Your sign-in has ended. Sign in again, then try again.";
    case 403:
      return "This account may not report on this project.";
    case 404:
      return body?.includes('"no_landed_change"')
        ? "This project has no landed change with this number."
        : "The server does not take these reports yet.";
    case 409:
      return "The commit this change landed as is not confirmed yet. Try again later.";
    case 400:
    case 415:
    case 422:
      return "The server did not accept the report as this page wrote it.";
    case 429:
      return "The server is busy. Try again in a minute.";
    default:
      return null;
  }
}

function describeFailure(error: unknown): SendFailure {
  const status = httpStatusOf(error);
  const reason =
    status === null ? null : refusalReason(status, httpBodyOf(error));
  return reason === null
    ? {
        certain: false,
        reason: "No answer confirmed it. Sending it again is safe.",
      }
    : { certain: true, reason };
}

/**
 * The reports this page sent, by change. The page owns this so that a report
 * outlives its row being collapsed, filtered out or read again.
 */
export function useLandOutcomeReports(): LandOutcomeReports {
  const [states, setStates] = useState<Record<string, ReportState>>({});
  // Checked and set in the same tick as the press, which state is not: two
  // presses before a render would both read "not sending".
  const inFlight = useRef(new Set<string>());

  const send = useCallback<LandOutcomeReports["send"]>(
    async (key, change, outcome, tenant) => {
      if (inFlight.current.has(key)) return;
      inFlight.current.add(key);
      const settle = (next: (standing: Answer | null) => ReportState) =>
        setStates((all) => ({
          ...all,
          [key]: next(all[key]?.standing ?? null),
        }));
      settle((standing) => ({ standing, last: outcome, phase: "sending" }));
      try {
        await reportLandOutcome(change, outcome, { tenant });
        settle(() => ({
          standing: outcome === "withdrawn" ? null : outcome,
          last: outcome,
          phase: "recorded",
        }));
      } catch (error) {
        settle((standing) => ({
          standing,
          last: outcome,
          phase: "failed",
          failure: describeFailure(error),
        }));
      } finally {
        inFlight.current.delete(key);
      }
    },
    []
  );

  const get = useCallback((key: string) => states[key], [states]);
  return { get, send };
}

/** The line that says what happened to the last press (`lands.operator.6`). */
function outcomeMessage(state: ReportState | undefined): string {
  if (!state) return "";
  const { standing, last, phase, failure } = state;
  if (phase === "sending") {
    return last === "withdrawn"
      ? "Taking your report back…"
      : "Sending your report…";
  }
  if (phase === "recorded") {
    return last === "withdrawn"
      ? "Recorded: your report is taken back."
      : `Recorded: you said “${ANSWER_LABEL[last]}”.`;
  }
  const hedge = failure?.certain ? "" : ", as far as this page can tell";
  return standing
    ? `Undo not recorded${hedge}. Your earlier report still stands: “${ANSWER_LABEL[standing]}”. ${failure?.reason}`
    : `Not recorded${hedge}. ${failure?.reason}`;
}

export function LandOutcomeControl({
  change,
  reports,
}: {
  change: LandedChange;
  reports: LandOutcomeReports;
}) {
  const { user } = useAuth();
  const { tenants, activeTenantId } = useTenant();
  const noteId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const key = `${activeTenantId ?? ""}|${change.repo}#${change.pr_number}`;
  const state = reports.get(key);
  const sending = state?.phase === "sending";

  // A settled press replaces the button that was pressed. Keep the keyboard
  // here rather than letting it fall back to the top of the page.
  const wasSending = useRef(false);
  useEffect(() => {
    if (
      wasSending.current &&
      !sending &&
      document.activeElement === document.body
    ) {
      rootRef.current?.focus({ preventScroll: true });
    }
    wasSending.current = sending;
  }, [sending]);

  // The console's own rule for who may use a write control: an administrator of
  // the project on screen.
  if (!isActiveTenantCoordAdmin({ user, tenants, activeTenantId })) return null;

  const send = (outcome: LandOutcome) =>
    void reports.send(key, change, outcome, activeTenantId);

  // `aria-disabled`, not `disabled`, which would drop keyboard focus mid-send.
  // `reports.send` is what refuses the second press.
  const button = (label: string, outcome: LandOutcome, testId: string) => (
    <Button
      type="button"
      // Not `outline`: its border is the expanded row's own background colour.
      variant="secondary"
      size="sm"
      aria-disabled={sending || undefined}
      aria-describedby={noteId}
      className="aria-disabled:opacity-50 aria-disabled:cursor-default"
      onClick={() => send(outcome)}
      data-testid={testId}
    >
      {label}
    </Button>
  );

  const message = outcomeMessage(state);
  const failed = state?.phase === "failed";

  return (
    <div
      ref={rootRef}
      role="group"
      aria-label={`Your report on #${change.pr_number}`}
      tabIndex={-1}
      className="space-y-1.5 outline-none"
      data-testid="coord-land-outcome"
    >
      <div className="flex flex-wrap items-center gap-2">
        {state?.standing ? (
          // lands.operator.6
          button(
            failed ? "Try undo again" : "Undo",
            "withdrawn",
            "coord-land-outcome-undo"
          )
        ) : (
          // lands.operator.5
          <>
            {button(ANSWER_LABEL.failed, "failed", "coord-land-outcome-failed")}
            {button(ANSWER_LABEL.held, "held", "coord-land-outcome-held")}
            {failed &&
              state &&
              button("Try again", state.last, "coord-land-outcome-retry")}
          </>
        )}
        {/* lands.operator.6. Always mounted: a live region added together with
            its text is not announced. */}
        <span
          role="status"
          className={`inline-flex items-center gap-1.5 text-xs ${
            failed ? "text-destructive" : "text-foreground/90"
          }`}
          data-testid="coord-land-outcome-message"
        >
          {sending && <Loader2 className="h-3 w-3 animate-spin" aria-hidden />}
          {message}
        </span>
      </div>
      {/* lands.operator.5: what happens next */}
      <p
        id={noteId}
        className="text-xs text-muted-foreground"
        data-testid="coord-land-outcome-note"
      >
        A report is kept with your account, starts nothing by itself, and is not
        shown on this page.
      </p>
    </div>
  );
}
