"use client";

/**
 * The parts every live block shares: its frame, the notice it shows in place
 * of content, the states a report can be in before it is ready, and the line
 * naming which report and which stop a block shows.
 *
 * A block never renders a silent nothing (plan
 * `2026-11-07-interactive-stakeholder-reports-in-the-project-overview` D2):
 * loading, a failed read, a report the project does not have and a block that
 * is not available yet each say so, in the overview's plain voice.
 */

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useUIComponent } from "@qontinui/ui-bridge/react";
import { Skeleton } from "@/components/ui/skeleton";
import { describeFailure } from "@/components/overview/LoadFailure";
import { Provenance } from "@/components/presentation/Provenance";
import { formatDay } from "@/app/(app)/overview/_lib/timeline";
import { cn } from "@/lib/utils";
import {
  stopsWithheldWhole,
  type ReportState,
  type ReportView,
  type ViewSnapshot,
} from "./ReportContext";
import { Served, servedText } from "./served";
import { methodWords } from "./vocabulary";

/** The frame around one block, outside the document's prose styles. */
export function BlockFrame({
  name,
  uiBridgeId,
  label,
  children,
}: {
  /** The block's name (`report-scorecard`). */
  name: string;
  uiBridgeId: string;
  /** What the block is, for assistive technology. */
  label?: string;
  children: ReactNode;
}) {
  return (
    <section
      className="not-prose my-6 rounded-md border border-border p-4 text-sm"
      aria-label={label}
      data-overview-block={name}
      data-ui-bridge-id={uiBridgeId}
    >
      {children}
    </section>
  );
}

/** A plain-language notice standing in for a block's content. */
export function BlockNotice({
  title,
  detail,
  uiBridgeId,
  tone = "info",
  live,
  children,
}: {
  title: ReactNode;
  detail?: ReactNode;
  uiBridgeId?: string;
  /** `problem` for a block a writer must fix or a read that failed. */
  tone?: "info" | "problem";
  /**
   * A live region, announced when it appears. Defaults to true for a
   * `problem` notice (a read that failed, a block that cannot show: it
   * replaces content a reader was waiting for) and false for an informational
   * one, which is simply part of the page. An explicit value wins.
   */
  live?: boolean;
  children?: ReactNode;
}) {
  return (
    <div
      role={(live ?? tone === "problem") ? "status" : undefined}
      className={cn(
        "border-l-2 pl-4",
        tone === "problem" ? "border-destructive" : "border-border"
      )}
      data-ui-bridge-id={uiBridgeId}
    >
      <p className="text-[15px] leading-relaxed text-foreground">{title}</p>
      {detail && (
        <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
          {detail}
        </p>
      )}
      {children}
    </div>
  );
}

/**
 * "Try again" for a report that failed to load: reads it again.
 *
 * One read at a time: while a re-read is outstanding the button is disabled
 * and busy, and a repeat click or UI Bridge call is ignored. When the re-read
 * fails too the notice says so ("Still can't be read"), so the live region
 * announces something new instead of staying silent.
 *
 * The UI Bridge registration and the button share one id, and it is not
 * registered under the block's bare id until the block's ordinal is final
 * (`settled`): until then it holds a private id, so it can never replace or
 * remove another block's registration.
 */
function RetryRead({
  retry,
  uiBridgeId,
  settled,
}: {
  retry: () => Promise<void>;
  uiBridgeId: string;
  settled: boolean;
}) {
  const pending = useId();
  const [busy, setBusy] = useState(false);
  const [failures, setFailures] = useState(0);
  const inFlight = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const run = useCallback(async () => {
    if (inFlight.current) return false;
    inFlight.current = true;
    setBusy(true);
    try {
      await retry();
    } finally {
      inFlight.current = false;
      if (mounted.current) {
        setBusy(false);
        // Still mounted once the read has landed: it failed again.
        setFailures((n) => n + 1);
      }
    }
    return true;
  }, [retry]);
  const id = settled ? uiBridgeId : `${uiBridgeId}.pending.${pending}`;
  useUIComponent({
    id,
    name: "Try again",
    description: "Reads this report again",
    actions: [
      {
        id: "retry",
        label: "Try again",
        effect: "read" as const,
        handler: () => run(),
      },
    ],
  });
  return (
    <>
      {failures > 0 && (
        <p className="mt-1 text-sm text-muted-foreground">
          Still can&rsquo;t be read
          {failures > 1 ? ` (tried again ${failures} times)` : " (tried again)"}
          .
        </p>
      )}
      <button
        type="button"
        onClick={() => void run()}
        disabled={busy}
        aria-busy={busy}
        className="mt-2 rounded-md border border-border px-3 py-1.5 text-sm text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
        data-ui-bridge-id={id}
      >
        {busy ? "Trying again\u2026" : "Try again"}
      </button>
    </>
  );
}

/** A report that is not ready to show: loading, unreadable, or not there. */
export function ReportNotReady({
  state,
  uiBridgeId,
  settled,
}: {
  state: Exclude<ReportState, { status: "ready" }>;
  uiBridgeId: string;
  /** The block's id is final: only then is Try again registered under it. */
  settled: boolean;
}) {
  if (state.status === "loading") {
    return (
      <div
        className="space-y-2"
        role="status"
        aria-busy
        aria-label="Loading the report"
        data-ui-bridge-id={`${uiBridgeId}.loading`}
      >
        <Skeleton className="h-5 w-48" />
        <Skeleton className="h-4 w-full" />
      </div>
    );
  }
  if (state.status === "missing") {
    return (
      <BlockNotice
        tone="problem"
        title={
          <>
            No report named <code>{state.slug}</code> in this project
          </>
        }
        detail="Check the report's name in this block's settings."
        uiBridgeId={`${uiBridgeId}.missing`}
      />
    );
  }
  return (
    <BlockNotice
      tone="problem"
      live
      title={
        state.httpStatus === 403
          ? "You can't open this report."
          : "This report can't be read right now."
      }
      detail={
        // A 403's own sentence says who may read it; ours would guess.
        state.httpStatus === 403
          ? state.message
          : describeFailure(state.message, state.httpStatus)
      }
      uiBridgeId={`${uiBridgeId}.error`}
    >
      {state.retry && (
        <RetryRead
          retry={state.retry}
          uiBridgeId={`${uiBridgeId}.retry`}
          settled={settled}
        />
      )}
      {/* A 403 already says its whole answer above. */}
      {state.httpStatus !== 403 && (
        <details className="mt-2 text-xs text-muted-foreground">
          <summary className="inline-block cursor-pointer select-none rounded-sm py-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            Technical details
          </summary>
          <p className="mt-1 break-all font-mono">{state.message}</p>
        </details>
      )}
    </BlockNotice>
  );
}

/** A report with no stop to show: none published, or none the server would
 *  show. The second is never said as the first. */
export function NoStops({
  view,
  uiBridgeId,
}: {
  view: ReportView;
  uiBridgeId: string;
}) {
  return (
    <BlockNotice
      title={
        view.total === 0
          ? "No stops have been published for this report yet."
          : "None of this report's stops can be shown."
      }
      uiBridgeId={`${uiBridgeId}.empty`}
    />
  );
}

/** A stop with nothing before it, in words: the report's first, unless the
 *  server withheld whole stops, any of which may have come before it. */
export function firstStopWords(view: ReportView): string {
  return stopsWithheldWhole(view).length > 0
    ? "the first stop shown"
    : "the report's first stop";
}

/** "Baseline review, 13 Oct 2026 · Full review" — a stop in words. */
export function StopWords({ stop }: { stop: ViewSnapshot }) {
  return (
    <>
      <Served text={stop.label} />
      {", "}
      {formatDay(stop.as_of.slice(0, 10)) ?? "date unknown"}
      {" · "}
      {methodWords(stop.method_kind)}
    </>
  );
}

/**
 * Where a stop's figures came from and when they were true: how it was
 * measured, and its as-of (D5 — every figure, cell and item shows its source
 * and as-of). `persistent`, because overview pages are reading surfaces, not
 * lens pages.
 */
export function StopProvenance({ stop }: { stop: ViewSnapshot }) {
  return (
    <div className="mt-2">
      <Provenance
        persistent
        source={`${methodWords(stop.method_kind)}: ${servedText(stop.method_label)}`}
        asOf={stop.as_of}
      />
    </div>
  );
}

/** The line over a report block: which report, and which stop it shows. */
export function ReportContextLine({
  title,
  stop,
}: {
  title: string;
  stop: ViewSnapshot | null;
}) {
  return (
    <p className="mb-3 text-xs text-muted-foreground">
      <span className="text-foreground">
        <Served text={title} />
      </span>
      {stop ? (
        <>
          {" · "}
          <StopWords stop={stop} />
        </>
      ) : null}
    </p>
  );
}
