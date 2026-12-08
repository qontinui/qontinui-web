"use client";

/**
 * Agent-claims observability dashboard.
 *
 * Plan `2026-05-18-agent-spawn-coordination.md` Phase 5.
 *
 * Four sections:
 *  1. Active claims — filter by kind + resource_key prefix.
 *  2. Recent conflicts — in-memory ring buffer (coord-side).
 *  3. Recent steals — `event='admin_stolen'` audit rows.
 *  4. Gates — coord's default gate page (the newest 100, any verdict),
 *     with an honest count. It does not decide: an open approval links to
 *     `/admin/coord/gates?gate=<id>`, which reads that gate from the server
 *     (plan `2026-12-02-coord-gates-page-cannot-reach-gates-older-than-its-newest-200`
 *     Phase 3). The Active claims gate column reads each held anchor's open
 *     gates on its own, never from that page.
 *
 * A stale-claim ALERTS section (`coord.alerts` rows whose key starts
 * `claim-`) used to sit between steals and gates. Plan
 * `2026-09-18-notifications-are-agent-actions-and-alerts-are-agent-work`
 * Phase 8 deleted it with its `/operations/claims/alerts` proxy: raw alert
 * rows are agents' work, and the operator's rollup of them is the Dev Ops
 * page's Conditions panel.
 *
 * All sections poll every 10s through the web backend's
 * `/api/v1/operations/claims/*` proxy (the browser can't speak directly
 * to coord because coord has no CORS layer), via the typed client
 * (`@/lib/api/operations/claims` + `coordGates`) on `httpClient` — which
 * attaches the operator bearer the bare `fetch` this file used to make never
 * sent (plan `2026-10-04-web-coord-operator-pages-are-monolith-components-with-hand-typed-urls`
 * Phase 7 batch 1).
 */

import Link from "next/link";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { humanizePredicate } from "@/components/operations/gatesPredicate";
import type { GatePredicate } from "@/components/operations/types";
import { useSingleFlightPoll } from "@/components/operations/useSingleFlightPoll";
import {
  Filter,
  Layers,
  RefreshCw,
  ShieldAlert,
  ShieldOff,
  TimerOff,
  XCircle,
} from "lucide-react";

import { relativeTime as consoleRelativeTime } from "@/components/console";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { httpBodyOf, httpStatusOf } from "@/components/admin/coord/httpStatus";
import { COORD_DASHBOARD_POLL_OPTIONS } from "@/components/operations/coordPollError";
import {
  fetchActiveClaims,
  fetchAgentStatus,
  fetchClaimSteals,
  fetchRecentConflicts,
  CLAIMS_ROUTES_LABEL,
  type ActiveClaimsResponse,
  type AgentStatusRow,
  type ConflictEntry,
  type StealRow,
} from "@/lib/api/operations/claims";
import {
  fetchGatesList,
  gatesListEnvelope,
  type GateListEntry,
  type GatesListEnvelope,
} from "@/lib/api/operations/coordGates";

const POLL_INTERVAL_MS = 10_000;

const KIND_OPTIONS = [
  { value: "phase", label: "phase" },
  { value: "file_glob", label: "file_glob" },
  { value: "branch_name", label: "branch_name" },
  { value: "worktree", label: "worktree" },
  { value: "alembic_revision", label: "alembic_revision" },
  { value: "ci_wait", label: "ci_wait" },
];

// ---------------------------------------------------------------------------
// Wire shapes — owned by the typed client (`lib/api/operations/claims.ts`,
// `coordGates.ts`), which mirrors the coord JSON.
// ---------------------------------------------------------------------------

type GateEntry = GateListEntry;

/** How many gates the per-anchor reads may have in flight at once. */
export const ANCHOR_READS_IN_FLIGHT = 4;
/** The shortest interval between two passes of the per-anchor gate reads. */
const ANCHOR_POLL_MS = 30_000;
/** Each held anchor adds this much to the interval, so one open tab's full
 *  passes send at most one per-anchor read per second on average however many
 *  anchors the fleet holds (300 anchors: a pass every 5 minutes, not 300 reads
 *  per 30 s). Between passes only an anchor that newly appears is read, once. */
export const ANCHOR_READ_SPACING_MS = 1_000;

/** The interval between passes of the per-anchor reads for `anchors` anchors. */
export function anchorPollMs(anchors: number): number {
  return Math.max(ANCHOR_POLL_MS, anchors * ANCHOR_READ_SPACING_MS);
}
/** Coord's page bound for one anchor's open gates. */
const ANCHOR_READ_LIMIT = 100;

/** One held anchor's open-gate read: not yet answered, failed, or read. */
export type AnchorGateReading =
  | { state: "pending" }
  | { state: "failed" }
  | { state: "read"; envelope: GatesListEnvelope };

/**
 * The Active claims gate cell for one anchor. A read that did not answer —
 * pending, failed, or an answer that does not say whether it is complete —
 * is `–`, never `0` (served `verification-and-evidence`
 * `unknown-must-not-render-as-a-default`).
 */
export function anchorGateCountText(
  reading: AnchorGateReading | undefined
): string {
  if (!reading || reading.state !== "read") return "–";
  const { shown, total, truncated } = reading.envelope;
  if (truncated === false) return String(shown);
  if (total !== null) return String(total);
  if (truncated === true) return `≥${shown}`;
  return "–";
}

/**
 * Why an anchor's gate cell reads `–`: the cell says the state, so a read
 * that failed or answered without saying whether it is complete is not
 * reported as never read. `null` when the cell shows a count.
 */
export function anchorGateUnknownReason(
  reading: AnchorGateReading | undefined
): string | null {
  if (anchorGateCountText(reading) !== "–") return null;
  if (!reading || reading.state === "pending")
    return "This anchor's open gates have not been read yet";
  if (reading.state === "failed")
    return "The read of this anchor's open gates failed";
  return "The read answered but did not say whether it holds every open gate";
}

/**
 * The Gates section's count line: "newest N of M gates" when coord counted
 * the total, else "N shown, total unknown".
 */
export function gatesPageCountText(envelope: GatesListEnvelope): string {
  return envelope.total !== null
    ? `newest ${envelope.shown} of ${envelope.total} gates`
    : `${envelope.shown} shown, total unknown`;
}

const NO_ANCHORS: ReadonlyArray<{ kind: string; resource_key: string }> = [];

const anchorKey = (kind: string, resourceKey: string) =>
  `${kind}:${resourceKey}`;

/** How often the full-pass timer checks whether a pass is due. */
const ANCHOR_TICK_MS = 1_000;

/** One anchor's open-gate read. A read that does not answer is `failed`. */
async function readAnchorGates(a: {
  kind: string;
  resourceKey: string;
}): Promise<AnchorGateReading> {
  try {
    const body = await fetchGatesList(COORD_DASHBOARD_POLL_OPTIONS, {
      verdict: "open",
      claimKind: a.kind,
      resourceKey: a.resourceKey,
      limit: ANCHOR_READ_LIMIT,
    });
    return { state: "read", envelope: gatesListEnvelope(body) };
  } catch {
    return { state: "failed" };
  }
}

/**
 * Read each held anchor's open gates (`verdict=open&claim_kind&resource_key`)
 * through one queue drained by at most {@link ANCHOR_READS_IN_FLIGHT} readers.
 *
 * - A change in the set of anchors reads at once only the anchors that have no
 *   answer yet (new ones, and any a retired read never answered). The rest
 *   keep their reading and wait for the timer, so claim churn between two
 *   10 s claim polls does not re-read every anchor.
 * - A full pass over every held anchor runs every {@link anchorPollMs} on one
 *   clock that a set change does not reset (a reset clock under steady churn
 *   would never fire). A pass that comes due while reads are queued or in
 *   flight waits, and none starts while the tab is hidden.
 * - A manual Refresh (`rereadAll`) is one more full pass over every held
 *   anchor, and counts as the timer's pass, so an operator who acted on a gate
 *   elsewhere can see every count re-read without waiting for the clock. A
 *   Refresh made while reads are queued or in flight does not stack a second
 *   pass on them: it starts one pass once they have drained, however many
 *   clicks came meanwhile, so every click is answered by reads made after it.
 *
 * So, Refresh clicks aside, one open tab sends at most about one per-anchor
 * read per second on average, plus one read per anchor that newly appears.
 * Each Refresh adds at most one pass (one read per held anchor), and passes
 * never overlap. An anchor keeps its last reading until a new one lands; a
 * released anchor's reading is dropped.
 */
function useAnchorGateReadings(
  anchors: ReadonlyArray<{ kind: string; resource_key: string }>
): { readings: Map<string, AnchorGateReading>; rereadAll: () => void } {
  const [readings, setReadings] = useState<Map<string, AnchorGateReading>>(
    () => new Map()
  );
  const unique = useMemo(() => {
    const seen = new Map<string, { kind: string; resourceKey: string }>();
    for (const a of anchors)
      seen.set(anchorKey(a.kind, a.resource_key), {
        kind: a.kind,
        resourceKey: a.resource_key,
      });
    return seen;
  }, [anchors]);
  const setKey = [...unique.keys()].sort().join("\n");

  // The held set the readers and the timer act on (synced by the set effect).
  const held = useRef(new Map<string, { kind: string; resourceKey: string }>());
  // Anchors with a landed reading.
  const answered = useRef(new Set<string>());
  // Anchors waiting to be read, in order; a key is queued at most once.
  const queue = useRef(new Set<string>());
  // Anchors whose read is in flight (never queued again meanwhile).
  const reading = useRef(new Set<string>());
  // False once the page is left: readers stop at their next anchor.
  const alive = useRef(false);
  const lastFullPass = useRef(0);
  // A Refresh waiting for the reads in progress to drain.
  const refreshPending = useRef(false);

  const pump = useCallback(() => {
    // A Refresh waits until nothing is queued or in flight, then is one pass.
    if (
      alive.current &&
      refreshPending.current &&
      queue.current.size === 0 &&
      reading.current.size === 0
    ) {
      refreshPending.current = false;
      lastFullPass.current = Date.now();
      for (const key of held.current.keys()) queue.current.add(key);
    }
    while (
      alive.current &&
      reading.current.size < ANCHOR_READS_IN_FLIGHT &&
      queue.current.size > 0
    ) {
      const key = queue.current.values().next().value as string;
      queue.current.delete(key);
      const a = held.current.get(key);
      if (!a) continue; // released while it waited
      reading.current.add(key);
      void readAnchorGates(a).then((answer) => {
        reading.current.delete(key);
        if (!alive.current) return;
        if (held.current.has(key)) {
          answered.current.add(key);
          setReadings((prev) => {
            const out = new Map<string, AnchorGateReading>();
            for (const [k, v] of prev) if (held.current.has(k)) out.set(k, v);
            return out.set(key, answer);
          });
        }
        pump();
      });
    }
  }, []);

  // The full-pass clock: mounted once, never reset by a set change.
  useEffect(() => {
    alive.current = true;
    lastFullPass.current = Date.now();
    const pendingQueue = queue.current;
    const timer = setInterval(() => {
      if (
        typeof document !== "undefined" &&
        document.visibilityState === "hidden"
      )
        return;
      if (queue.current.size > 0 || reading.current.size > 0) return;
      const now = Date.now();
      if (now - lastFullPass.current < anchorPollMs(held.current.size)) return;
      lastFullPass.current = now;
      for (const key of held.current.keys()) queue.current.add(key);
      pump();
    }, ANCHOR_TICK_MS);
    return () => {
      clearInterval(timer);
      // Leave the page: readers stop at their next anchor rather than reading
      // every remaining claim for a page nobody is viewing.
      alive.current = false;
      pendingQueue.clear();
    };
  }, [pump]);

  // A changed set reads only the anchors with no answer yet.
  useEffect(() => {
    held.current = unique;
    for (const key of [...answered.current])
      if (!unique.has(key)) answered.current.delete(key);
    for (const key of [...queue.current])
      if (!unique.has(key)) queue.current.delete(key);
    for (const key of unique.keys())
      if (!answered.current.has(key) && !reading.current.has(key))
        queue.current.add(key);
    pump();
    // `setKey` names the set; `unique` is rebuilt with it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [setKey, pump]);

  // A manual Refresh: one full pass over every held anchor, as soon as the
  // reads in progress have drained (at once when none are).
  const rereadAll = useCallback(() => {
    refreshPending.current = true;
    pump();
  }, [pump]);

  return { readings, rereadAll };
}

// ---------------------------------------------------------------------------
// Tiny helpers
// ---------------------------------------------------------------------------

/**
 * The error text this dashboard has always shown: `HTTP <status>`, plus the
 * first 120 characters of the body where `withBody`. The typed client rejects
 * a non-2xx as `<METHOD> <url> failed: <status> - <body>`, so the status and
 * body are read back out of that; a transport error keeps its own message.
 */
function dashboardErrorText(e: unknown, withBody: boolean): string {
  const status = httpStatusOf(e);
  if (status === null) return e instanceof Error ? e.message : String(e);
  if (!withBody) return `HTTP ${status}`;
  return `HTTP ${status}: ${(httpBodyOf(e) ?? "").slice(0, 120)}`;
}

/**
 * This surface's relative timestamps, rendered through the console primitive.
 *
 * `@/components/console`'s barrel names `/admin/agent-claims` as a surface it
 * serves, so the private copy that used to sit here was the barrel's claim
 * being false by one function. Kept as a named wrapper rather than inlined at
 * every call site because `absent: "—"` is a per-surface choice — the console's
 * own default is `never` — and stating it once is what keeps it consistent.
 */
function relativeTime(iso?: string | null): string {
  return consoleRelativeTime(iso, { absent: "—" });
}

function shortId(id?: string | null): string {
  if (!id) return "—";
  return id.length > 12 ? `${id.slice(0, 8)}…` : id;
}

function verdictVariant(
  verdict: string
): "default" | "destructive" | "secondary" | "outline" {
  switch (verdict) {
    case "open":
      return "default"; // yellow/warning — uses the default badge
    case "cleared":
      return "secondary"; // green/success
    case "failed":
      return "destructive"; // red
    // `withdrawn` (registrant cancelled its own request) tones like `failed`
    // — consistent with the coord console's GatesTable — but keeps its own
    // label (the badge renders the verdict text verbatim).
    case "withdrawn":
      return "destructive";
    default:
      return "outline";
  }
}

function verdictClassName(verdict: string): string {
  switch (verdict) {
    case "open":
      return "bg-yellow-100 text-yellow-800 border-yellow-300";
    case "cleared":
      return "bg-green-100 text-green-800 border-green-300";
    case "failed":
      return "bg-red-100 text-red-800 border-red-300";
    case "withdrawn":
      return "bg-red-100 text-red-800 border-red-300";
    default:
      return "";
  }
}

export function formatPredicate(pred: Record<string, unknown>): string {
  switch (pred.kind) {
    case "pr_merged":
      return `PR Merged: ${pred.repo} #${pred.pr_number}`;
    case "deploy_healthy":
      return `Deploy Healthy: ${pred.service} @ ${pred.expected_rev}`;
    case "claim_terminal":
      return `Claim Terminal: ${pred.claim_kind}:${pred.resource_key}`;
    case "operator_approval":
      return `Operator Approval: ${pred.prompt}`;
    case "ci_green":
      return `CI Green: ${pred.repo} @ ${String(pred.head_sha).slice(0, 7)}`;
    case "ref_exists":
      return `Ref Exists: ${pred.repo}:${pred.ref_name}`;
    case "time_elapsed":
      // A since_gate soak's stored `since` is a parked far-future stamp, which
      // the raw JSON below would put on screen.
      return pred.since_gate
        ? humanizePredicate(pred as unknown as GatePredicate)
        : JSON.stringify(pred);
    default:
      return JSON.stringify(pred);
  }
}

// ---------------------------------------------------------------------------
// Section 1 — Active claims
// ---------------------------------------------------------------------------

function ActiveClaimsSection() {
  // Per-instance prefix for the gate cells' reason ids (aria-describedby).
  const reasonIdBase = useId();
  const [kind, setKind] = useState("phase");
  const [prefix, setPrefix] = useState("");
  // Legacy claim-metadata fallback (current source until cutover completes).
  const [data, setData] = useState<ActiveClaimsResponse | null>(null);
  // Preferred coord-native source. `null` = not yet resolved / empty for
  // tenant (→ render the fallback); a non-empty array = render structured.
  const [agentStatus, setAgentStatus] = useState<AgentStatusRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const fetchData = useCallback(
    async (isCurrent: () => boolean) => {
      // --- Preferred read: coord-native agent_status ----------------------
      // Best-effort. Any failure (HTTP error, coord unreachable, network)
      // never surfaces as a dashboard error — we just fall through to the
      // legacy claim path below so the section never goes blank/500 during
      // the migration. On success-with-rows we short-circuit the fallback.
      let usedAgentStatus = false;
      try {
        const body = await fetchAgentStatus(COORD_DASHBOARD_POLL_OPTIONS);
        if (!isCurrent()) return;
        const rows = Array.isArray(body.agents) ? body.agents : [];
        if (rows.length > 0) {
          setAgentStatus(rows);
          setError(null);
          usedAgentStatus = true;
        } else {
          // No agent_status rows for this tenant yet → dual-read fallback.
          setAgentStatus(null);
        }
      } catch {
        // Swallow (a non-2xx included) — fall through to the legacy claim path.
        if (!isCurrent()) return;
        setAgentStatus(null);
      }

      if (usedAgentStatus) {
        setLoading(false);
        return;
      }

      // --- Fallback read: legacy claim metadata ---------------------------
      try {
        const body = await fetchActiveClaims(
          kind,
          prefix,
          COORD_DASHBOARD_POLL_OPTIONS
        );
        if (!isCurrent()) return;
        setData(body);
        setError(null);
      } catch (e) {
        if (!isCurrent()) return;
        setError(dashboardErrorText(e, true));
      } finally {
        if (isCurrent()) setLoading(false);
      }
    },
    [kind, prefix]
  );

  // Declared BEFORE the poll: a new question shows the skeleton again.
  useEffect(() => {
    setLoading(true);
  }, [fetchData]);

  const { refresh: refreshData } = useSingleFlightPoll(
    fetchData,
    POLL_INTERVAL_MS
  );

  const usingAgentStatus = agentStatus !== null && agentStatus.length > 0;
  const { readings: gateReadings, rereadAll: rereadAnchorGates } =
    useAnchorGateReadings(
      usingAgentStatus ? NO_ANCHORS : (data?.holders ?? NO_ANCHORS)
    );
  const count = usingAgentStatus
    ? agentStatus.length
    : (data?.holders.length ?? 0);

  return (
    <Card data-testid="claims-active-section">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Layers className="h-4 w-4" />
          {usingAgentStatus ? "Active agents" : "Active claims"}
          <Badge variant="outline" className="ml-2">
            {count}
            {!usingAgentStatus && data?.truncated ? "+" : ""}
          </Badge>
          {usingAgentStatus ? (
            <Badge variant="secondary" className="ml-1 text-[10px]">
              coord.agent_status
            </Badge>
          ) : null}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {/* The kind/prefix filter only drives the legacy claim fallback.
            When the structured agent_status source is live, hide it to
            avoid implying it filters that table. */}
        {!usingAgentStatus ? (
          <div className="flex flex-wrap items-center gap-2">
            <Filter className="h-4 w-4 text-muted-foreground" />
            <Select value={kind} onValueChange={setKind}>
              <SelectTrigger
                className="w-[180px]"
                data-testid="claims-active-kind-select"
              >
                <SelectValue placeholder="kind" />
              </SelectTrigger>
              <SelectContent>
                {KIND_OPTIONS.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>
                    {opt.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Input
              placeholder="resource_key prefix (e.g. plan:my-plan:)"
              value={prefix}
              onChange={(e) => setPrefix(e.target.value)}
              className="max-w-md"
              data-testid="claims-active-prefix-input"
            />
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                void refreshData();
                rereadAnchorGates();
              }}
              data-testid="claims-active-refresh"
            >
              <RefreshCw className="h-3 w-3" />
            </Button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                void refreshData();
                rereadAnchorGates();
              }}
              data-testid="claims-active-refresh"
            >
              <RefreshCw className="h-3 w-3" />
            </Button>
          </div>
        )}

        {error && (
          <p className="text-sm text-destructive">Failed to load: {error}</p>
        )}

        {loading && !data && !usingAgentStatus ? (
          <Skeleton className="h-24 w-full" />
        ) : usingAgentStatus ? (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>work_unit_id</TableHead>
                <TableHead>status</TableHead>
                <TableHead>topic</TableHead>
                <TableHead>device</TableHead>
                <TableHead>blocked_on</TableHead>
                <TableHead>intent_globs</TableHead>
                <TableHead className="w-[100px] text-right">updated</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {agentStatus.map((a) => (
                <TableRow
                  key={`${a.device_id}:${a.work_unit_id}`}
                  data-testid="agent-status-row"
                >
                  <TableCell className="font-mono text-xs">
                    {a.work_unit_id}
                  </TableCell>
                  <TableCell className="text-xs">{a.status_text}</TableCell>
                  <TableCell className="font-mono text-xs">
                    {a.correlation_topic}
                  </TableCell>
                  <TableCell className="font-mono text-xs">
                    {shortId(a.device_id)}
                  </TableCell>
                  <TableCell className="text-xs">
                    {a.blocked_on ? (
                      <Badge className="bg-red-100 text-red-800 border-red-300">
                        {a.blocked_on}
                      </Badge>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </TableCell>
                  <TableCell className="font-mono text-[10px] text-muted-foreground">
                    {a.intent_globs && a.intent_globs.length > 0
                      ? a.intent_globs.join(", ")
                      : "—"}
                  </TableCell>
                  <TableCell className="text-right text-xs text-muted-foreground tabular-nums">
                    {relativeTime(a.updated_at)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : data && data.holders.length > 0 ? (
          <TooltipProvider delayDuration={100}>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>resource_key</TableHead>
                  <TableHead>machine_id</TableHead>
                  <TableHead className="w-[120px] text-right">
                    ttl_seconds
                  </TableHead>
                  <TableHead className="w-[80px] text-right">gates</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.holders.map((h, rowIndex) => {
                  const reading = gateReadings.get(
                    anchorKey(h.kind, h.resource_key)
                  );
                  const gateText = anchorGateCountText(reading);
                  return (
                    <TableRow
                      key={`${h.kind}:${h.resource_key}`}
                      data-testid="claims-active-row"
                    >
                      <TableCell className="font-mono text-xs">
                        {h.resource_key}
                        {h.status_text ? (
                          <div
                            className="mt-1 font-sans text-xs italic text-muted-foreground whitespace-normal"
                            data-testid="claims-status-text"
                          >
                            {h.status_text}
                          </div>
                        ) : null}
                        {h.blocked_on ? (
                          <div
                            className="mt-1 font-sans text-xs font-medium text-amber-600 dark:text-amber-400 whitespace-normal"
                            data-testid="claims-blocked-on"
                          >
                            ⛔ blocked: {h.blocked_on}
                          </div>
                        ) : null}
                      </TableCell>
                      <TableCell className="font-mono text-xs">
                        {shortId(h.machine_id)}
                      </TableCell>
                      <TableCell className="text-right text-xs tabular-nums">
                        {h.ttl_seconds}
                      </TableCell>
                      <TableCell
                        className="text-right"
                        data-testid="claims-gate-count"
                        data-count={gateText}
                      >
                        {gateText === "–" ? (
                          // The trigger is an image named "count unknown" and
                          // DESCRIBED by the reason (one sr-only copy, beside
                          // it, referenced by id). The tooltip shows the same
                          // words to sighted users on hover and keyboard focus
                          // (Escape closes it; portalled, so the table never
                          // clips it); Radix's own describedby, which points at
                          // a hidden role="tooltip" copy, is replaced by ours.
                          <>
                            <Tooltip>
                              <TooltipTrigger
                                asChild
                                aria-describedby={`${reasonIdBase}-${rowIndex}`}
                              >
                                <span
                                  role="img"
                                  aria-label="Gate count unknown"
                                  className="cursor-help text-xs text-muted-foreground"
                                  tabIndex={0}
                                  data-testid="claims-gate-unknown"
                                >
                                  –
                                </span>
                              </TooltipTrigger>
                              <TooltipContent
                                aria-hidden="true"
                                data-testid="claims-gate-unknown-popup"
                              >
                                {anchorGateUnknownReason(reading)}
                              </TooltipContent>
                            </Tooltip>
                            <span
                              id={`${reasonIdBase}-${rowIndex}`}
                              className="sr-only"
                              data-testid="claims-gate-unknown-reason"
                            >
                              {anchorGateUnknownReason(reading)}
                            </span>
                          </>
                        ) : gateText === "0" ? (
                          <span className="text-xs text-muted-foreground">
                            0
                          </span>
                        ) : (
                          <Badge className="bg-yellow-100 text-yellow-800 border-yellow-300">
                            {gateText} open
                          </Badge>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </TooltipProvider>
        ) : (
          <p className="text-sm text-muted-foreground italic">
            No active claims for kind={kind}
            {prefix ? `, prefix=${prefix}` : ""}.
          </p>
        )}
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Section 2 — Recent conflicts
// ---------------------------------------------------------------------------

function RecentConflictsSection() {
  const [entries, setEntries] = useState<ConflictEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchData = useCallback(async (isCurrent: () => boolean) => {
    try {
      const body = await fetchRecentConflicts(50, COORD_DASHBOARD_POLL_OPTIONS);
      if (!isCurrent()) return;
      setEntries(Array.isArray(body.entries) ? body.entries : []);
      setError(null);
    } catch (e) {
      if (!isCurrent()) return;
      setError(dashboardErrorText(e, false));
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, []);

  useSingleFlightPoll(fetchData, POLL_INTERVAL_MS);

  return (
    <Card data-testid="claims-conflicts-section">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <XCircle className="h-4 w-4 text-amber-500" />
          Recent conflicts
          <Badge variant="outline" className="ml-2">
            {entries.length}
          </Badge>
        </CardTitle>
      </CardHeader>
      <CardContent>
        {error && (
          <p className="text-sm text-destructive">Failed to load: {error}</p>
        )}
        {loading && entries.length === 0 ? (
          <Skeleton className="h-16 w-full" />
        ) : entries.length > 0 ? (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-[100px]">when</TableHead>
                <TableHead className="w-[100px]">kind</TableHead>
                <TableHead>resource_key</TableHead>
                <TableHead>requesting</TableHead>
                <TableHead>current_holder</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {entries.map((e, i) => (
                <TableRow
                  key={`${e.recorded_at}-${i}`}
                  data-testid="claims-conflict-row"
                >
                  <TableCell className="text-xs text-muted-foreground">
                    {relativeTime(e.recorded_at)}
                  </TableCell>
                  <TableCell className="font-mono text-xs">{e.kind}</TableCell>
                  <TableCell className="font-mono text-xs">
                    {e.resource_key}
                  </TableCell>
                  <TableCell className="font-mono text-xs">
                    {shortId(e.requesting_machine_id)}
                  </TableCell>
                  <TableCell className="font-mono text-xs">
                    {shortId(e.current_holder)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : (
          <p className="text-sm text-muted-foreground italic">
            No conflicts in the last 200 events.
          </p>
        )}
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Section 3 — Recent steals
// ---------------------------------------------------------------------------

function RecentStealsSection() {
  const [rows, setRows] = useState<StealRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchData = useCallback(async (isCurrent: () => boolean) => {
    try {
      const body = await fetchClaimSteals(50, COORD_DASHBOARD_POLL_OPTIONS);
      if (!isCurrent()) return;
      setRows(Array.isArray(body.rows) ? body.rows : []);
      setError(null);
    } catch (e) {
      if (!isCurrent()) return;
      setError(dashboardErrorText(e, false));
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, []);

  useSingleFlightPoll(fetchData, POLL_INTERVAL_MS);

  return (
    <Card data-testid="claims-steals-section">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <ShieldOff className="h-4 w-4 text-orange-500" />
          Recent steals (last 24h)
          <Badge variant="outline" className="ml-2">
            {rows.length}
          </Badge>
        </CardTitle>
      </CardHeader>
      <CardContent>
        {error && (
          <p className="text-sm text-destructive">Failed to load: {error}</p>
        )}
        {loading && rows.length === 0 ? (
          <Skeleton className="h-16 w-full" />
        ) : rows.length > 0 ? (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-[100px]">when</TableHead>
                <TableHead className="w-[100px]">kind</TableHead>
                <TableHead>resource_key</TableHead>
                <TableHead>from</TableHead>
                <TableHead>by</TableHead>
                <TableHead>reason</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r, i) => (
                <TableRow
                  key={`${r.occurred_at}-${i}`}
                  data-testid="claims-steal-row"
                >
                  <TableCell className="text-xs text-muted-foreground">
                    {relativeTime(r.occurred_at)}
                  </TableCell>
                  <TableCell className="font-mono text-xs">
                    {r.claim_kind}
                  </TableCell>
                  <TableCell className="font-mono text-xs">
                    {r.resource_key}
                  </TableCell>
                  <TableCell className="font-mono text-xs">
                    {shortId(r.stolen_from_machine_id)}
                  </TableCell>
                  <TableCell className="font-mono text-xs">
                    {shortId(r.stolen_by_machine_id)}
                  </TableCell>
                  <TableCell className="text-xs">
                    {r.steal_reason ?? "—"}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : (
          <p className="text-sm text-muted-foreground italic">
            No steal events in the last 24h.
          </p>
        )}
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Section 4 — Gates
// ---------------------------------------------------------------------------

function GatesSection() {
  const [loading, setLoading] = useState(true);
  const [envelope, setEnvelope] = useState<GatesListEnvelope | null>(null);
  const [error, setError] = useState<string | null>(null);

  const fetchData = useCallback(async (isCurrent: () => boolean) => {
    try {
      const body = await fetchGatesList(COORD_DASHBOARD_POLL_OPTIONS);
      if (!isCurrent()) return;
      setEnvelope(gatesListEnvelope(body));
      setError(null);
    } catch (e) {
      if (!isCurrent()) return;
      setError(dashboardErrorText(e, false));
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, []);

  useSingleFlightPoll(fetchData, POLL_INTERVAL_MS);

  const allGates: GateEntry[] = envelope?.rows ?? [];

  return (
    <Card data-testid="gates-section">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <ShieldAlert className="h-4 w-4 text-yellow-500" />
          Gates
          {envelope ? (
            <Badge
              variant="outline"
              className="ml-2"
              data-testid="gates-section-count"
            >
              {gatesPageCountText(envelope)}
            </Badge>
          ) : null}
        </CardTitle>
      </CardHeader>
      <CardContent>
        {error && (
          <p className="text-sm text-destructive">Failed to load: {error}</p>
        )}
        {loading && allGates.length === 0 ? (
          <Skeleton className="h-16 w-full" />
        ) : allGates.length > 0 ? (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Predicate</TableHead>
                <TableHead>Anchor</TableHead>
                <TableHead className="w-[100px]">Verdict</TableHead>
                <TableHead className="w-[100px]">Evaluated</TableHead>
                <TableHead className="w-[100px]">Cleared</TableHead>
                <TableHead className="w-[140px]">Decide</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {allGates.map((g) => {
                const anchor =
                  g.claim_kind && g.resource_key
                    ? `${g.claim_kind}:${g.resource_key}`
                    : g.plan_id && g.phase_name
                      ? `plan:${g.phase_name}`
                      : (g.plan_id ?? "—");
                const isOperatorApproval =
                  g.predicate?.kind === "operator_approval";

                return (
                  <TableRow key={g.gate_id} data-testid="gates-row">
                    <TableCell className="text-xs">
                      {formatPredicate(g.predicate)}
                    </TableCell>
                    <TableCell className="font-mono text-xs">
                      {anchor}
                    </TableCell>
                    <TableCell>
                      <Badge
                        variant={verdictVariant(g.verdict)}
                        className={verdictClassName(g.verdict)}
                      >
                        {g.verdict}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {relativeTime(g.evaluated_at)}
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {relativeTime(g.cleared_at)}
                    </TableCell>
                    <TableCell>
                      {isOperatorApproval && g.verdict === "open" ? (
                        <Link
                          href={`/admin/coord/gates?gate=${encodeURIComponent(g.gate_id)}`}
                          className="text-xs text-primary underline-offset-2 hover:underline"
                          data-testid="gate-decide-link"
                        >
                          Decide on Gates
                        </Link>
                      ) : (
                        <span className="text-xs text-muted-foreground">—</span>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        ) : (
          <p className="text-sm text-muted-foreground italic">
            No gates registered.
          </p>
        )}
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Composed dashboard
// ---------------------------------------------------------------------------

export default function AgentClaimsDashboard() {
  return (
    <div className="space-y-6" data-testid="agent-claims-dashboard">
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <TimerOff className="h-3 w-3" />
        Polls every {POLL_INTERVAL_MS / 1000}s · backed by{" "}
        <code className="rounded bg-muted px-1">{CLAIMS_ROUTES_LABEL}</code>
      </div>
      <ActiveClaimsSection />
      <RecentConflictsSection />
      <RecentStealsSection />
      <GatesSection />
    </div>
  );
}
