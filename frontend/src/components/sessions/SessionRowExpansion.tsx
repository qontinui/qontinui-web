"use client";

/**
 * SessionRowExpansion — what a click on a `/sessions` row earns.
 *
 * Plan `2026-08-26-sessions-console-consolidation.md` Phase 2 / D3, and the
 * console style guide's R5: **detail expands IN PLACE**, never as a slide-over.
 * The panel is `RecordDetail`, whose five slots are fixed by the primitive and
 * are not this page's choice:
 *
 * | slot | what this surface puts in it |
 * |---|---|
 * | `why` | the link to the full view, the row's identity (computer, account, kind, last heartbeat), and what could not be found, if anything |
 * | `problems` | what the session's COMPUTER reports: locks and statuses of all its sessions |
 * | `actions` | the two transcript stores |
 * | `history` | the coord lineage timeline (worktree / claim / build / merge) |
 * | `raw` | the ids, mono, last |
 *
 * ## Every read is asked for itself (D2)
 *
 * Three coordination reads run in parallel and each is classified on its own:
 * a **404 is an answer** (coord's list does not have this session), any other failure is
 * **unknown** (we could not ask). `Promise.allSettled` with a shared "loaded"
 * flag — the shape `SessionDetail` uses — cannot tell those apart, and a page
 * that renders the second as the first reports an outage as an all-clear.
 *
 * Nothing fetches until the row is OPEN. `RecordList` keeps one row open at a
 * time, so this is bounded at one session's worth of reads no matter how large
 * the fleet is.
 *
 * ## How an open row STAYS current (Phase 4)
 *
 * Not with a timer. The row follows the session's already-shipped SSE stream
 * and re-issues the three reads when coord says something happened
 * (`liveRevalidation.ts`). The console's single 10s interval refreshes the
 * list; this stream refreshes the open row; nothing polls twice.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { SubprojectChipCell } from "@/components/admin/coord/subprojects/SubprojectChip";
import type { SubprojectChip } from "@/components/admin/coord/subprojects/subprojectStatus";
import { Lock } from "lucide-react";
import { RecordDetail, relativeTime } from "@/components/console";
import { Badge } from "@/components/ui/badge";
import {
  getSessionAgentStatus,
  getSessionClaims,
  getSessionLineage,
} from "@/lib/api/operations/sessions";
import { LineageTimeline } from "./LineageTimeline";
import {
  useSessionEventRevalidation,
  type SessionRevalidationOptions,
} from "./liveRevalidation";
import {
  classifyLifecycleError,
  foldRevalidation,
  type HalfResult,
} from "./sessionKeyResolution";
import type { AccountCell } from "./sessionAccount";
import {
  agentSessionId,
  deriveSessionStatus,
  hasAgentHalf,
  hasLifecycleHalf,
  rowClassExplanation,
  type ConsolidatedSessionRow,
  type HalfExtent,
} from "./sessionConsoleStatus";
import {
  AccountValue,
  HeartbeatValue,
  KindValue,
  MachineValue,
  accountState,
  machineTitle,
  type MachineLabel,
} from "./SessionRowIdentity";
import { TranscriptStoresPanel } from "./TranscriptStoresPanel";
import type { TranscriptStoresState } from "./TranscriptStoresPanel";
import type { AgentStatus, LineageAction, SessionClaim } from "./types";

/** The three coordination reads, each with its own answer/non-answer split. */
export interface SessionCoordination {
  claims: HalfResult<SessionClaim[]>;
  agents: HalfResult<AgentStatus[]>;
  lineage: HalfResult<LineageAction[]>;
}

export interface CoordinationReaders {
  claims?: typeof getSessionClaims;
  agents?: typeof getSessionAgentStatus;
  lineage?: typeof getSessionLineage;
}

const IDLE: HalfResult<never> = { state: "loading" };

/**
 * Read the coordination half for one session while the row is open, and keep
 * it current over that session's OWN SSE stream (Phase 4).
 *
 * `classifyLifecycleError` is reused verbatim rather than re-spelled: all
 * three routes throw the same `SessionsApiError`, and the 404-is-an-answer
 * split must not be written twice.
 *
 * ## Refresh is SSE-driven, never a timer
 *
 * The first read fires when the row opens. After that, `coord.session_events`
 * for THIS session is followed through the already-shipped
 * `subscribeSessionEvents` client and a qualifying event re-issues the three
 * reads — see `liveRevalidation.ts` for the denylist and the coalescing. There
 * is no second interval anywhere on this surface: the console's one 10s poll
 * refreshes the LIST, this stream refreshes the OPEN ROW, and they answer
 * different questions.
 *
 * ## A failed re-read does not erase what we hold
 *
 * A revalidation that does not land leaves the previous answer on screen,
 * marked `stale` by {@link foldRevalidation}, rather than dropping the panel
 * back to a dash. Coord answering 404 is different and DOES replace it. The
 * first read has nothing to retain, so it is applied unfolded.
 */
export function useSessionCoordination(
  sessionId: string | null,
  enabled: boolean,
  readers: CoordinationReaders = {},
  revalidation: SessionRevalidationOptions = {}
): SessionCoordination {
  const [state, setState] = useState<SessionCoordination>({
    claims: IDLE,
    agents: IDLE,
    lineage: IDLE,
  });

  const {
    claims: readClaims,
    agents: readAgents,
    lineage: readLineage,
  } = readers;

  /**
   * Issue all three reads once. `refresh` is `false` for the read that opens
   * the row (nothing to retain) and `true` for every SSE-driven one.
   *
   * Returns the `AbortController` so both callers can cancel in flight: the
   * mount effect on teardown, the revalidation on the next trigger.
   */
  const readAll = useCallback(
    (id: string, refresh: boolean): AbortController => {
      const ctrl = new AbortController();

      const run = <T, R>(
        read: (sid: string, signal?: AbortSignal) => Promise<R>,
        pick: (value: R) => T,
        apply: (result: HalfResult<T>) => void
      ) => {
        void read(id, ctrl.signal)
          .then((value) => {
            if (!ctrl.signal.aborted) {
              apply({ state: "resolved", value: pick(value) });
            }
          })
          .catch((err: unknown) => {
            if ((err as { name?: string })?.name === "AbortError") return;
            if (!ctrl.signal.aborted) {
              apply(classifyLifecycleError(err) as HalfResult<T>);
            }
          });
      };

      // Written out per half rather than through one generic applier: the
      // three payload types are unrelated, and a `keyof` indexer over them
      // widens `prev[key]` into a union TypeScript cannot narrow back.
      const fold = <T,>(prev: HalfResult<T>, next: HalfResult<T>) =>
        refresh ? foldRevalidation(prev, next) : next;

      run(
        readClaims ?? getSessionClaims,
        (r) => r.claims ?? [],
        (claims) =>
          setState((prev) => ({ ...prev, claims: fold(prev.claims, claims) }))
      );
      run(
        readAgents ?? getSessionAgentStatus,
        (r) => r.agents ?? [],
        (agents) =>
          setState((prev) => ({ ...prev, agents: fold(prev.agents, agents) }))
      );
      run(
        readLineage ?? getSessionLineage,
        (r) => r.actions ?? [],
        (lineage) =>
          setState((prev) => ({
            ...prev,
            lineage: fold(prev.lineage, lineage),
          }))
      );

      return ctrl;
    },
    [readClaims, readAgents, readLineage]
  );

  useEffect(() => {
    if (!enabled || !sessionId) return;
    const ctrl = readAll(sessionId, false);
    return () => ctrl.abort();
  }, [enabled, sessionId, readAll]);

  // The SSE half. A revalidation supersedes any earlier one still in flight,
  // so a burst that outruns the network cannot interleave two answers, and the
  // last one is aborted on unmount rather than left to set state on a gone row.
  const inflight = useRef<AbortController | null>(null);
  const revalidate = useCallback(() => {
    if (!sessionId) return;
    inflight.current?.abort();
    inflight.current = readAll(sessionId, true);
  }, [sessionId, readAll]);

  useSessionEventRevalidation(sessionId, enabled, revalidate, revalidation);

  useEffect(
    () => () => {
      inflight.current?.abort();
      inflight.current = null;
    },
    []
  );

  return state;
}

export interface SessionRowExpansionProps {
  row: ConsolidatedSessionRow;
  /**
   * The row's Account cell, as its column renders it. Required rather than
   * re-derived here: the console derives it once per row (it also feeds the
   * account facet), and a second derivation could disagree with the column.
   */
  account: AccountCell;
  /** device_id → the console's machine label, the one the column renders. */
  machineLabel: MachineLabel;
  /**
   * The lifecycle half's extent. While it is full or of unknown size, an
   * `agent_only` row's explanation is narrowed to the lifecycle rows coord
   * served (`rowClassExplanation`); absent, the class's own claim stands.
   */
  lifecycleHalf?: HalfExtent;
  coordination: SessionCoordination;
  stores: TranscriptStoresState;
  /** Injected for tests so relative timestamps are deterministic. */
  now?: number;
  /** The session's subproject (plan 2026-11-08 subprojects, Phase 6): the
   *  row's line names it; this is where it opens, since the line is one
   *  button. Absent on a surface that does not look it up. */
  subproject?: SubprojectChip;
}

export function SessionRowExpansion({
  row,
  account,
  machineLabel,
  lifecycleHalf,
  coordination,
  stores,
  now,
  subproject,
}: SessionRowExpansionProps) {
  const agentId = agentSessionId(row);
  const status = deriveSessionStatus(row, { now });
  const explanation = rowClassExplanation(row, { lifecycle: lifecycleHalf });

  return (
    <RecordDetail
      data-testid="sessions-console-detail"
      why={
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-3">
            <Link
              href={`/sessions/${encodeURIComponent(row.id)}`}
              className="text-xs underline underline-offset-2"
              data-testid="sessions-console-open-full"
            >
              Open full view ↗
            </Link>
            {subproject !== undefined && (
              <span className="text-xs text-muted-foreground">
                Subproject:{" "}
                <SubprojectChipCell
                  chip={subproject}
                  data-testid="sessions-console-detail-subproject"
                />
              </span>
            )}
          </div>
          {/* The row drops the reason where it is narrow; here it is whole. */}
          {status.reason && (
            <p className="text-sm" data-testid="sessions-console-detail-reason">
              <span className="font-medium">{status.label}</span>:{" "}
              {status.reason}
              {row.session_status === "waiting_human" &&
                status.kind === "needs-you" && (
                  <>
                    {/* The status is the session's own word: it may have asked
                        in its window only, and then no question is listed. */}
                    . If it sent the question here, it is under{" "}
                    <Link
                      href="/admin/coord/questions"
                      className="underline underline-offset-2"
                    >
                      Questions
                    </Link>
                    . If not, answer in the session itself.
                  </>
                )}
            </p>
          )}
          {explanation && (
            <p className="text-xs text-muted-foreground">{explanation}</p>
          )}
          <IdentityList
            row={row}
            account={account}
            machineLabel={machineLabel}
            now={now}
          />
        </div>
      }
      problems={
        <div
          className="space-y-2"
          data-testid="sessions-console-detail-coordination"
        >
          {/* Both routes answer for the session's device, not for the session:
              coord's claim and status rows carry no session id. Said here, or
              an open row would credit this session with its neighbours' work.
              The claims route skips a lock kind it could not read and still
              answers 200, so neither a count nor a none is complete. */}
          <p className="text-xs font-medium text-muted-foreground">
            All sessions on {machineLabel(row.device_id) ?? "its computer"}
          </p>
          <HalfBlock
            half={coordination.claims}
            testId="sessions-console-detail-claims"
            unknownWhy="The locks could not be read. There may be some."
            absentWhy="Locks not read: coord's session list does not have this session."
            empty="No locks found. Some kinds may not have been read."
            render={(claims) => (
              <details>
                <summary className="cursor-pointer text-xs text-muted-foreground">
                  {claims.length} {claims.length === 1 ? "lock" : "locks"}{" "}
                  found. Some kinds may not have been read.
                </summary>
                <ul className="mt-1 space-y-1">
                  {claims.map((claim) => (
                    <li
                      key={claim.id}
                      className="flex flex-wrap items-center gap-x-2 text-xs"
                    >
                      <Lock className="size-3 text-muted-foreground" />
                      <Badge
                        variant="outline"
                        className="font-mono text-[10px]"
                      >
                        {claim.kind}
                      </Badge>
                      <span
                        className="font-mono truncate max-w-[28rem]"
                        title={claim.resource_key}
                      >
                        {claim.resource_key}
                      </span>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          />
          <HalfBlock
            half={coordination.agents}
            testId="sessions-console-detail-agent-status"
            unknownWhy="The reported statuses could not be read."
            absentWhy="Statuses not read: coord's session list does not have this session."
            empty="No status reported."
            render={(agents) => (
              <details>
                <summary className="cursor-pointer text-xs text-muted-foreground">
                  {agents.length} reported{" "}
                  {agents.length === 1 ? "status" : "statuses"}
                </summary>
                <ul className="mt-1 space-y-1">
                  {agents.map((agent) => (
                    <li key={agent.id} className="text-xs">
                      <span className="font-medium">
                        {agent.status_text ?? "no status text"}
                      </span>
                      {agent.blocked_on && (
                        <span className="ml-2 text-amber-300">
                          blocked on {agent.blocked_on}
                        </span>
                      )}
                      <span className="ml-2 text-muted-foreground">
                        {relativeTime(agent.updated_at, { now })}
                      </span>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          />
        </div>
      }
      actions={
        <div className="space-y-3">
          <TranscriptStoresPanel
            live={stores.live}
            archived={stores.archived}
            heading="Transcripts"
          />
        </div>
      }
      history={
        <div
          className="space-y-2"
          data-testid="sessions-console-detail-lineage"
        >
          <p className="text-xs font-medium text-muted-foreground">
            History: worktrees, claims, builds, merges
          </p>
          {hasAgentHalf(row) === false ? (
            <p
              className="text-xs text-muted-foreground"
              data-testid="sessions-console-detail-lineage-na"
            >
              No agent ran in this session, so it has no history.
            </p>
          ) : (
            <HalfBlock
              half={coordination.lineage}
              testId="sessions-console-detail-lineage-actions"
              unknownWhy="Its history could not be read."
              absentWhy="No history is recorded for this session."
              empty="No worktree, claim, build or merge yet."
              render={(actions) => <LineageTimeline actions={actions} />}
            />
          )}
        </div>
      }
      raw={
        <dl className="grid grid-cols-[10rem_1fr] gap-x-3 gap-y-0.5 font-mono text-[10px] text-muted-foreground/60">
          <dt>row_class</dt>
          <dd>{row.row_class ?? "unknown"}</dd>
          <dt>coord.sessions.id</dt>
          <dd>
            {hasLifecycleHalf(row) === true ? (
              row.id
            ) : (
              <RawDash title="no coord.sessions row for this session" />
            )}
          </dd>
          <dt>agent_sessions.id</dt>
          <dd>
            {agentId ?? (
              <RawDash title="no agent-session id is known for this row" />
            )}
          </dd>
          <dt>device_id</dt>
          <dd>
            {row.device_id ?? <RawDash title="coord recorded no device" />}
          </dd>
        </dl>
      }
    />
  );
}

/**
 * The row's identity, ALWAYS rendered: machine, Claude account, session kind
 * and last heartbeat.
 *
 * A console narrower than the row's budget hides these as columns
 * (`SessionsConsole.tsx`), and `no-widget-may-hide-identifying-text` allows
 * that only because they are named here. Every value goes through the same
 * renderer as its column (`SessionRowIdentity.tsx`), so it dashes here for
 * exactly the reason the cell does, with the same sentence in the title. The
 * values wrap rather than truncate: this is where the full text lives.
 */
function IdentityList({
  row,
  account,
  machineLabel,
  now,
}: {
  row: ConsolidatedSessionRow;
  account: AccountCell;
  machineLabel: MachineLabel;
  now?: number;
}) {
  return (
    <dl
      className="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-0.5 text-xs"
      data-testid="sessions-console-expansion-identity"
    >
      <dt className="text-muted-foreground">computer</dt>
      <dd
        className="min-w-0 break-words"
        title={machineTitle(row)}
        data-testid="sessions-console-expansion-identity-machine"
      >
        <MachineValue row={row} machineLabel={machineLabel} />
      </dd>
      <dt className="text-muted-foreground">account</dt>
      <dd
        className="min-w-0 break-words"
        title={account.title}
        data-account-state={accountState(account)}
        data-testid="sessions-console-expansion-identity-account"
      >
        <AccountValue account={account} />
      </dd>
      <dt className="text-muted-foreground">kind</dt>
      <dd
        className="min-w-0 break-words"
        data-testid="sessions-console-expansion-identity-kind"
      >
        <KindValue row={row} />
      </dd>
      <dt className="text-muted-foreground">last heartbeat</dt>
      <dd
        className="min-w-0 tabular-nums"
        data-testid="sessions-console-expansion-identity-heartbeat"
      >
        <HeartbeatValue row={row} now={now} />
      </dd>
    </dl>
  );
}

/**
 * One read's three honest renderings: unknown, coord-answered-absent, and the
 * data. `resolved` with an EMPTY array is the fourth and it is data — coord
 * looked and there is nothing, which is a different sentence from both dashes
 * above it.
 *
 * `resolved` + `stale` is the fifth (Phase 4): a value we hold whose LAST
 * re-read did not land. It renders the data — throwing away a real answer
 * because a refresh blipped is the failure `readFailure.ts` exists to prevent
 * — with a note saying it is old.
 */
function HalfBlock<T>({
  half,
  testId,
  unknownWhy,
  absentWhy,
  empty,
  render,
}: {
  half: HalfResult<T[]>;
  testId: string;
  unknownWhy: string;
  absentWhy: string;
  empty: string;
  render: (value: T[]) => React.ReactNode;
}) {
  if (half.state === "loading") {
    return (
      <p className="text-xs text-muted-foreground" data-testid={testId}>
        reading…
      </p>
    );
  }
  if (half.state === "unknown") {
    return (
      <p className="text-xs text-muted-foreground" data-testid={testId}>
        {unknownWhy}
      </p>
    );
  }
  if (half.state === "absent") {
    return (
      <p className="text-xs text-muted-foreground" data-testid={testId}>
        {absentWhy}
      </p>
    );
  }
  const staleNote = half.stale ? (
    <p
      className="text-[10px] text-amber-300/80"
      data-testid={`${testId}-stale`}
      title="the last refresh of this read did not land — what is shown is the previous answer, not a new one"
    >
      last refresh failed — showing the previous answer
    </p>
  ) : null;

  if (half.value.length === 0) {
    return (
      <div data-testid={testId}>
        <p className="text-xs text-muted-foreground">{empty}</p>
        {staleNote}
      </div>
    );
  }
  return (
    <div data-testid={testId}>
      {render(half.value)}
      {staleNote}
    </div>
  );
}

function RawDash({ title }: { title: string }) {
  return (
    <span
      className="text-muted-foreground/70"
      title={title}
      data-testid="sessions-console-unknown"
    >
      –
    </span>
  );
}
