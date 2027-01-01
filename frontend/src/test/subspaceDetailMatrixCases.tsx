/**
 * The sub-space drawer over EVERY state of the reads behind it, in both modes
 * (plan `2026-10-23-console-presentation-spaces` Phase 5; `ux-priorities`
 * `a-status-signal-must-observe-the-state-it-names`): the cases, their oracle
 * and their registration, which the four `SubspaceDetail.matrix` slice files
 * share ("The slices", below). Test-only; nothing in the page imports it.
 *
 * Each review round found one more state in which a sentence in this drawer
 * named a state that did not hold. This module enumerates the states instead:
 *
 * - **Axis A — the page probe, for the row.** Answered, with each status the
 *   row's door can answer (implemented, partial with a coverage and with none
 *   to grade, blind, served, restricted, an error with a token, a 404 door,
 *   no cell for the row); the same answer HELD after the probe's refresh
 *   failed; no reading — a failed read, a degraded answer (coord unreachable,
 *   coord's catalog unreadable), a read react-query holds (offline, or online
 *   with none in flight), a failed refresh over a degraded answer; and in
 *   flight. Each answer is the body its door really sends. The envelope
 *   door's is coord's admin outbound body (`test-catalog.ts`
 *   `outboundEnvelope`). Its coverage is exactly 1 or 0, so it answers
 *   implemented or blind and never partial. It has no answer-level age: the
 *   backend serves its worst bucket's, which the drawer names as that
 *   bucket's. A backend that predates carrying it serves none, and so does
 *   an answer with no bucket; then its freshness is UNKNOWN. The frontend and
 *   the backend deploy separately, so both the dated and the undated answer
 *   are rows.
 * - **Axis B — the drawer's own raw read**, for a row on coord's twin door
 *   (`schema`, a verdict door; `worktree`, a report door): not made (online,
 *   offline), in flight, answered, FAILED with an earlier answer still held
 *   by react-query, failed with nothing held — and an answer, or a held one,
 *   whose body carries no reading or the OTHER kind of reading (coord out of
 *   shape). The envelope door (`outbound`) has no raw read: its reading is
 *   the probe's.
 * - **Coord's catalog**, held or unread. It gives the drawer one thing: the
 *   door shape of a row whose probe cell names none. Unread, such a door is
 *   unknown — the drawer reads it raw (the envelope door too, whose raw read
 *   never answers) and the body's own shape says verdict or report. Rows
 *   whose cell names its door read the same either way, so they are cells
 *   once.
 * - **Axis C — operator mode and presentation mode** (the page check runs on
 *   every presenting cell).
 *
 * Only combinations that cannot occur are left out, for three reasons:
 *
 * - One browser has one online state. So there is no probe held OFFLINE
 *   beside a drawer read held ONLINE, and no reverse of it.
 * - No drawer opens over an answer that refused EVERY reading (`resolve.ts`
 *   `allProbesRestricted`). Both views that open one replace themselves with
 *   the access notice then (`TwinAccessRestricted`), and the Twin map, which
 *   keeps its cards, opens no drawer: its parts say UNKNOWN naming the
 *   refusal (`probe-read.ts` `probeReadOf`, `TwinMap.test.tsx`). A refusal
 *   of the row alone is a row here (`restricted`).
 * - coord's twin door never serves the envelope door. `outbound` is outside
 *   its allow-set by design, so it answers 404 (`twin_routes.rs`,
 *   `twin_probe_door.rs`). So when the envelope door's shape is unknown and
 *   the drawer reads it raw, that read is only ever unmade, in flight or
 *   failed. It has no answered or retained arm (`UNANSWERED_OWN_ARMS`).
 *
 * Every other combination is a cell, and two rows the page does not probe
 * are checked under every kind of probe state.
 *
 * The expectations below are written out here, not imported from the
 * modules under test, so a sentence changed there is a sentence checked here.
 * The operator's words and the plain ones an evaluator reads (`plain`) stand
 * beside each other.
 * What every cell checks, beyond its own expectations: no reading is aged by
 * its own staleness ("data is 30s stale"); a reading's freshness is what its
 * door reported, so the envelope door's is never "live"; "Live credibility
 * envelope" heads only a reading the latest read returned; "this drawer's own
 * read of it" appears only beside such a reading; "no current reading" never
 * beside one; a status is "Last answer: …" exactly when the probe's refresh
 * failed over it; and nothing points at a report the drawer does not show.
 *
 * **The slices.** As one test file, these cases held whichever CI unit shard
 * ran them to their own time, however many shards there were (plan
 * `2026-12-08-web-frontend-ci-unit-tests-outrun-their-job-bounds-on-a-loaded-runner-so-both-jobs-are-cancelled`
 * Phase 2). They run instead in four slice files,
 * `SubspaceDetail.matrix.1.test.tsx` to `SubspaceDetail.matrix.4.test.tsx`,
 * which are byte-identical. Each holds the hoisted state and the `vi.mock`
 * block that reads it, so the census can import this module without
 * registering a mock, and each slice owns the state its own mocks read. Each
 * then makes one call, {@link runMatrixSlice} with its own file name, never
 * its own `k`. {@link MATRIX_SLICES} gives each file name its `k`, and
 * {@link matrixSliceCases} gives a slice the cases of {@link MATRIX_CASES}
 * whose pair falls to it in turn. A pair is a case and its mode twin: mode is
 * the innermost loop of both enumerations, so the twin is its neighbour, and
 * each slice carries an equal share of the slower presenting cases.
 * `SubspaceDetail.matrix.census.test.ts` holds the slices to all of that.
 *
 * **Type-checked.** Unlike the slices and the census, this module is not a
 * test file, and `tsconfig.typecheck.json` names it in `files` (its directory
 * is otherwise excluded), so `npm run type-check` compiles it in the app's
 * strict program, and with it the `src/test` modules it imports. That is why a kind
 * of case {@link runMatrixSlice} does not register fails `npm run type-check`
 * (CI's TypeScript check; `next build` ignores type errors), and why this
 * module uses no jest-dom matcher: that program has no jest-dom types.
 *
 * **Why it lives in `src/test`.** The cost-render scan
 * (`src/test/costRenderScan.ts`) reads every non-test module under a lens
 * page's tree and every module those reach. Beside the slices, under
 * `app/(app)/digital-twin/_components`, this module was such a module, and
 * through `@/test/presentation` it reached the currency tokens the scan
 * forbids; `costRenders.test.ts` went red on it.
 */

import { fireEvent, render, screen, within } from "@testing-library/react";
import { onlineManager } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { UNKNOWN_AMBER } from "@/components/console/statusRow";
import {
  expectPresentationSafe,
  renderInPresentationMode,
} from "@/test/presentation";
import type { ProbeQuery } from "@/app/(app)/digital-twin/_lib/probe-read";
import { STATUS_STYLES } from "@/app/(app)/digital-twin/_lib/status-presentation";
import {
  MANIFEST_SNAPSHOT_IDS,
  catalogDeclaring,
  outboundEnvelope,
} from "@/app/(app)/digital-twin/_lib/test-catalog";
import type {
  CellStatus,
  DoorShape,
  RawVerdictResponse,
  SubspaceProbe,
  SubspacesProbeResponse,
  TwinCatalogResponse,
  VerdictMetrics,
} from "@/app/(app)/digital-twin/_lib/types";
import { CoverageMatrix } from "@/app/(app)/digital-twin/_components/CoverageMatrix";

// ---------------------------------------------------------------------------
// The state the slice files' mocks read.

/** What the drawer's raw read (`useSubspaceRaw`) holds for one sub-space. */
interface RawRead {
  data?: RawVerdictResponse;
  isLoading?: boolean;
  isError?: boolean;
  error?: unknown;
  dataUpdatedAt?: number;
  errorUpdatedAt?: number;
}

/**
 * The page probe's query, as `useDigitalTwinSubspaces` returns it: the fields
 * `useProbeRead` takes from it, before it adds `online`.
 */
type ProbeState = Omit<ProbeQuery, "online">;

/**
 * The object each slice file hoists (`vi.hoisted`) and its mocks read: the
 * page probe's query, coord's catalog (`useTwinCatalog`'s data) and the
 * drawer's raw read per sub-space. Only the registered tests and the hooks
 * {@link runMatrixSlice} registers write it; the enumeration never reads it.
 */
export interface MatrixState {
  probe: ProbeState;
  catalog: TwinCatalogResponse | undefined;
  raw: Record<string, RawRead>;
}

// ---------------------------------------------------------------------------
// Times. Every age is read against the clock at render, so each is set well
// inside its minute: the probe answered 5 minutes ago, the drawer's own read
// 3 minutes ago, and the failed attempts 1 minute ago.

const PROBE_AGE_MS = 5.5 * 60_000;
const READ_AGE_MS = 3.5 * 60_000;
const FAIL_AGE_MS = 1.5 * 60_000;
const PROBE_AGE = "5m ago";
const READ_AGE = "3m ago";
const FAIL_AGE = "1m ago";

const PROBE_502 = new Error(
  "GET /api/v1/digital-twin/subspaces failed: 502 - upstream"
);
const rawFailure = (id: string) =>
  new Error(
    `GET /api/v1/digital-twin/subspace/${id}/raw failed: 502 - upstream`
  );

// ---------------------------------------------------------------------------
// The doors, and what each can answer.

type Door = "schema" | "worktree" | "outbound";

/** The door coord declares for each (`test-catalog.ts`). */
const DOOR_SHAPE: Record<Door, DoorShape> = {
  schema: "verdict_wrapper",
  worktree: "report",
  outbound: "envelope",
};

/** A status the probe answers with, and how the row's cell carries it. */
interface Answer {
  readonly name: string;
  /** The cell status it resolves to (its dot, while current). */
  readonly status: CellStatus;
  /** The Status label it reads as (before "Last answer: "). */
  readonly label: string;
  /**
   * What the probe found, as a predicate of it: a current answer's meaning
   * starts "Coord's live probe <predicate>", a held one's "… it <predicate>".
   */
  readonly predicate: string;
  /** The row's cell in the probe's answer; `null` = no cell for the row. */
  readonly cell: (id: string) => SubspaceProbe | null;
  /** It is not a reading of the observer: an error, or a refusal. */
  readonly notAReading: boolean;
  /** The envelope door's reading of this answer, in words; none without. */
  readonly envelopeProse?: string;
  /** What that reading's envelope says of its age. */
  readonly envelopeFreshness?: Freshness;
  /** The probe error token the row carries, if any. */
  readonly token?: string;
  /** The same answer as an evaluator is told it. */
  readonly plain: PlainAnswer;
}

/** An answer in the words shown while presenting. */
interface PlainAnswer {
  readonly label: string;
  /** What the reading found: whole sentences, the same for a kept answer. */
  readonly finding: string;
  readonly envelopeProse?: string;
  readonly envelopeFreshness?: Freshness;
}

/**
 * The metrics the backend copies out of a twin-door DriftVerdict, from which
 * it grades the status (`_classify`). Only the coverage reaches the drawer:
 * a twin-door row's Summary is the drawer's own read.
 */
const verdictMetrics = (
  coverage: number | null,
  driftClass = "none"
): VerdictMetrics => ({
  coverage,
  credibility: 0.95,
  posterior: 0.9,
  staleness_seconds: null,
  provenance: "alembic_graph",
  drift_class: driftClass,
});

const graded = (
  status: "implemented" | "partial" | "blind",
  name: string,
  label: string,
  predicate: string,
  cellMetrics: VerdictMetrics,
  plain: PlainAnswer,
  envelope?: { prose: string; freshness: Freshness }
): Answer => ({
  name,
  status,
  label,
  predicate,
  cell: (id) => ({
    id,
    status,
    metrics: cellMetrics,
    door_shape: DOOR_SHAPE[id as Door],
  }),
  notAReading: false,
  envelopeProse: envelope?.prose,
  envelopeFreshness: envelope?.freshness,
  plain,
});

const FOUND_FULL =
  "found this observer answering with full coverage for this tenant.";
const FOUND_BLIND =
  "found this observer answering but unable to determine the state: disabled, unconfigured, out of date, or unable to read or judge its source.";
/**
 * What a reading's envelope says of its age: the age its door served, or
 * UNKNOWN on the ignorance floor, with why, where none was served.
 */
type Freshness = { readonly reported: string } | { readonly unknown: string };

/** The envelope door's answer with no age served (an older backend, or no bucket). */
const NO_AGE =
  "from persisted_oplog; no age was served for this reading, so its freshness when read is UNKNOWN.";
const UNSERVED: Freshness = {
  unknown: "No age was served for this reading.",
};

const PLAIN_LIVE = {
  label: "Read in full",
  finding:
    "It gave a reading, and the reading covered all, or nearly all, of this part.",
};
const PLAIN_BLIND = {
  label: "No clear reading",
  finding:
    "This part was asked, but the answer does not settle its state. It may be switched off, not set up, out of date, or unable to read or judge its source.",
};
const PLAIN_UNSERVED: Freshness = {
  unknown: "The reading came without its age.",
};

/** The twin door's verdicts, which `schema` answers with. */
const IMPLEMENTED = graded(
  "implemented",
  "implemented",
  "Live",
  FOUND_FULL,
  verdictMetrics(1),
  PLAIN_LIVE
);
const PARTIAL = graded(
  "partial",
  "partial",
  "Partial",
  "found this observer answering, but from an incomplete or older reading (coverage below 100%).",
  verdictMetrics(0.6),
  {
    label: "Read in part",
    finding: "It gave a reading, but an incomplete or an older one.",
  }
);
/** The backend's partial for an answer that carried no coverage to grade. */
const PARTIAL_UNGRADED = graded(
  "partial",
  "partial (no coverage to grade)",
  "Partial",
  "found this observer answering, with no coverage in its answer to grade.",
  verdictMetrics(null),
  {
    label: "Read in part",
    finding:
      "It gave a reading, but the reading did not say how much it covered.",
  }
);
const BLIND = graded(
  "blind",
  "blind",
  "Blind",
  FOUND_BLIND,
  verdictMetrics(0, "unknown"),
  PLAIN_BLIND
);

/**
 * coord's admin outbound door, which `outbound` answers with: its real body
 * (`outboundEnvelope`). Buckets observed, worst one exhausted: implemented,
 * dated by that bucket's age (12 s when read) — or, from a backend that
 * predates carrying it, with no age. No bucket: coverage 0 and drift
 * `unknown`, so blind, with no age.
 */
const OUTBOUND_IMPLEMENTED = graded(
  "implemented",
  "implemented (worst bucket exhausted, its age served)",
  "Live",
  FOUND_FULL,
  outboundEnvelope({ drift: "exhausted", ageSeconds: 12 }),
  {
    ...PLAIN_LIVE,
    envelopeProse:
      "Outside services: its limit is used up, or almost. The reading counts as covering 100% of it, with a trust rating of 95%, and one group in it was 12 s old when read.",
    envelopeFreshness: { reported: "12 s old (one group in it)" },
  },
  {
    prose:
      "Outbound is classified “exhausted”. Coverage 100%, credibility 95%; its worst bucket's data was 12s stale when read, from persisted_oplog.",
    freshness: { reported: "12s stale (worst bucket)" },
  }
);
const OUTBOUND_IMPLEMENTED_UNDATED = graded(
  "implemented",
  "implemented (worst bucket exhausted, no age served)",
  "Live",
  FOUND_FULL,
  outboundEnvelope({ drift: "exhausted", ageSeconds: null }),
  {
    ...PLAIN_LIVE,
    envelopeProse:
      "Outside services: its limit is used up, or almost. The reading counts as covering 100% of it, with a trust rating of 95%; the reading came without its age, so its age is UNKNOWN.",
    envelopeFreshness: PLAIN_UNSERVED,
  },
  {
    prose: `Outbound is classified “exhausted”. Coverage 100%, credibility 95%, ${NO_AGE}`,
    freshness: UNSERVED,
  }
);
const OUTBOUND_BLIND = graded(
  "blind",
  "blind (no bucket observed)",
  "Blind",
  FOUND_BLIND,
  outboundEnvelope(null),
  {
    ...PLAIN_BLIND,
    envelopeProse:
      "Outside services: unknown, this reading does not settle it. At least one source was not read, so the reading has no trust rating; the reading came without its age, so its age is UNKNOWN.",
    envelopeFreshness: PLAIN_UNSERVED,
  },
  {
    prose: `Outbound is unknown — the observer gave no usable verdict for your tenant. Coverage 0%, credibility 95%, ${NO_AGE}`,
    freshness: UNSERVED,
  }
);
const SERVED: Answer = {
  name: "served",
  status: "served",
  label: "Served",
  predicate:
    "was answered with coord's own report rather than a verdict — served, not graded: neither healthy nor broken.",
  cell: (id) => ({ id, status: "served", door_shape: "report" }),
  notAReading: false,
  plain: {
    label: "Read, not scored",
    finding:
      "It answered with a report this page does not score. It says neither that the part is healthy nor that it is broken.",
  },
};
const RESTRICTED: Answer = {
  name: "restricted",
  status: "restricted",
  label: "Restricted",
  predicate:
    "was refused this sub-space, which is Qontinui-internal (readable only by Qontinui's own operators) or, for the outbound budget, admin-only; your other sub-spaces are unaffected.",
  cell: (id) => ({
    id,
    status: "restricted",
    door_shape: DOOR_SHAPE[id as Door],
  }),
  notAReading: true,
  plain: {
    label: "Not shared",
    finding:
      "This reading is not shared with this workspace. The other parts are unaffected.",
  },
};
/**
 * A read the probe made that failed, as the backend's cell carries it: a
 * tool failure names the door shape, a timeout does not (coord's catalog
 * supplies it, when read).
 */
const errorWithToken = (
  token: "coord_tool_failed" | "coord_timeout",
  cause: string,
  plainCause: string
): Answer => ({
  name: `error (${token})`,
  status: "error",
  label: "Error",
  predicate: `could not read this observer (${cause}) — an honest error, never a fabricated ok.`,
  cell: (id) =>
    token === "coord_tool_failed"
      ? {
          id,
          status: "error",
          error: token,
          http_status: 502,
          door_shape: DOOR_SHAPE[id as Door],
        }
      : { id, status: "error", error: token },
  notAReading: true,
  token,
  plain: {
    label: "Read failed",
    finding: `The live reading failed: ${plainCause}.`,
  },
});
const NO_READING =
  "returned no reading of this observer: coord's door for it did not answer, or the probe's answer had no result for it — an honest error, never a fabricated ok.";
const PLAIN_NO_READING = {
  label: "Read failed",
  finding: "The live reading came back without this part.",
};
const ERROR_404: Answer = {
  name: "error (a 404 door)",
  status: "error",
  label: "Error",
  predicate: NO_READING,
  cell: (id) => ({
    id,
    status: "no_snapshot_tool",
    door_shape: DOOR_SHAPE[id as Door],
  }),
  notAReading: true,
  plain: PLAIN_NO_READING,
};
const ERROR_NO_CELL: Answer = {
  name: "error (no cell for the row)",
  status: "error",
  label: "Error",
  predicate: NO_READING,
  cell: () => null,
  notAReading: true,
  plain: PLAIN_NO_READING,
};

const ANSWERS: Record<Door, readonly Answer[]> = {
  schema: [
    IMPLEMENTED,
    PARTIAL,
    PARTIAL_UNGRADED,
    BLIND,
    RESTRICTED,
    errorWithToken(
      "coord_tool_failed",
      "coord's observer failed to answer",
      "the part failed to answer"
    ),
    ERROR_404,
    ERROR_NO_CELL,
  ],
  worktree: [
    SERVED,
    RESTRICTED,
    errorWithToken(
      "coord_tool_failed",
      "coord's observer failed to answer",
      "the part failed to answer"
    ),
    ERROR_404,
    ERROR_NO_CELL,
  ],
  outbound: [
    OUTBOUND_IMPLEMENTED,
    OUTBOUND_IMPLEMENTED_UNDATED,
    OUTBOUND_BLIND,
    RESTRICTED,
    errorWithToken(
      "coord_timeout",
      "the read timed out",
      "the reading timed out"
    ),
    ERROR_404,
    ERROR_NO_CELL,
  ],
};

/** The probe's answer: every declared row implemented, `id`'s as `answer`. */
function probeAnswer(id: string, answer: Answer): SubspacesProbeResponse {
  const subspaces: SubspaceProbe[] = [];
  for (const other of MANIFEST_SNAPSHOT_IDS) {
    if (other !== id) {
      subspaces.push({ id: other, status: "implemented" });
      continue;
    }
    const cell = answer.cell(id);
    if (cell) subspaces.push(cell);
  }
  return { subspaces, probed: subspaces.length, restricted: false };
}

/** The backend's degraded answer: no probe made, a stand-in per id. */
function degradedAnswer(token: string): SubspacesProbeResponse {
  return {
    subspaces: MANIFEST_SNAPSHOT_IDS.map((id) => ({
      id,
      status: "error" as const,
      error: token,
    })),
    probed: 0,
    restricted: false,
    degraded: true,
  };
}

// ---------------------------------------------------------------------------
// Axis A — the probe.

type ProbeKind = "answered" | "held" | "unknown" | "probing";

interface ProbeArm {
  readonly name: string;
  readonly kind: ProbeKind;
  /** For an answered or held arm: what it answered. */
  readonly answer?: Answer;
  /** For an unknown arm: why, as the Status meaning starts it. */
  readonly reason?: string;
  /** The same reason as an evaluator is told it. */
  readonly plainReason?: string;
  /** The Status chip's age, or `null` for none; "UNKNOWN" when undated. */
  readonly statusAge: string | null;
  /** The browser's online state this arm needs, or `null` for either. */
  readonly online: boolean | null;
  /** The probe query this arm is, for the row `id` read at `now`. */
  readonly arrange: (id: string, now: number) => ProbeState;
}

/**
 * A probe query holding `fields`, and otherwise no answer, no failure and no
 * read in flight.
 */
function probeQuery(fields: Partial<ProbeState>): ProbeState {
  return {
    data: undefined,
    isLoading: false,
    isError: false,
    error: null,
    dataUpdatedAt: 0,
    errorUpdatedAt: 0,
    ...fields,
  };
}

function probeArms(door: Door): ProbeArm[] {
  const arms: ProbeArm[] = [];
  for (const answer of ANSWERS[door]) {
    arms.push({
      name: `answered ${answer.name}`,
      kind: "answered",
      answer,
      statusAge: PROBE_AGE,
      online: null,
      arrange: (id, now) =>
        probeQuery({
          data: probeAnswer(id, answer),
          dataUpdatedAt: now - PROBE_AGE_MS,
        }),
    });
    arms.push({
      name: `held ${answer.name} after a failed refresh`,
      kind: "held",
      answer,
      statusAge: PROBE_AGE,
      online: null,
      arrange: (id, now) =>
        probeQuery({
          data: probeAnswer(id, answer),
          dataUpdatedAt: now - PROBE_AGE_MS,
          isError: true,
          error: PROBE_502,
          errorUpdatedAt: now - FAIL_AGE_MS,
        }),
    });
  }
  arms.push(
    {
      name: "failed with nothing held",
      kind: "unknown",
      reason: "Coord's live probe could not be read (HTTP 502)",
      plainReason:
        "The live reading could not be fetched (the service reported an error)",
      statusAge: FAIL_AGE,
      online: null,
      arrange: (_id, now) =>
        probeQuery({
          isError: true,
          error: PROBE_502,
          errorUpdatedAt: now - FAIL_AGE_MS,
        }),
    },
    {
      name: "degraded: coord unreachable",
      kind: "unknown",
      reason:
        "Coord's live probe could not be made: coord could not be reached",
      plainReason:
        "The live reading could not be made: the coordination service could not be reached",
      statusAge: FAIL_AGE,
      online: null,
      arrange: (_id, now) =>
        probeQuery({
          data: degradedAnswer("coord_unavailable"),
          dataUpdatedAt: now - FAIL_AGE_MS,
        }),
    },
    {
      name: "degraded: coord's catalog unreadable",
      kind: "unknown",
      reason:
        "Coord's live probe could not be made: coord's catalog of live probes could not be read",
      plainReason:
        "The live reading could not be made: the list of live readings could not be fetched",
      statusAge: FAIL_AGE,
      online: null,
      arrange: (_id, now) =>
        probeQuery({
          data: degradedAnswer("catalog_unavailable"),
          dataUpdatedAt: now - FAIL_AGE_MS,
        }),
    },
    {
      name: "held by react-query, offline",
      kind: "unknown",
      reason: "Coord's live probe has not answered: this browser is offline",
      plainReason: "No live reading has arrived: this browser is offline",
      statusAge: "UNKNOWN",
      online: false,
      arrange: () => probeQuery({}),
    },
    {
      name: "held by react-query, online",
      kind: "unknown",
      reason:
        "Coord's live probe has not answered, and no read of it is in flight",
      plainReason: "No live reading has arrived, and none is under way",
      statusAge: "UNKNOWN",
      online: true,
      arrange: () => probeQuery({}),
    },
    {
      name: "a failed refresh over a degraded answer",
      kind: "unknown",
      reason:
        "Coord's live probe could not be made: coord could not be reached",
      plainReason:
        "The live reading could not be made: the coordination service could not be reached",
      statusAge: PROBE_AGE,
      online: null,
      arrange: (_id, now) =>
        probeQuery({
          data: degradedAnswer("coord_unavailable"),
          dataUpdatedAt: now - PROBE_AGE_MS,
          isError: true,
          error: PROBE_502,
          errorUpdatedAt: now - FAIL_AGE_MS,
        }),
    },
    {
      name: "in flight",
      kind: "probing",
      statusAge: null,
      online: null,
      arrange: () => probeQuery({ isLoading: true }),
    }
  );
  return arms;
}

// ---------------------------------------------------------------------------
// Axis B — the drawer's own raw read.

type OwnKind = "unmade" | "in-flight" | "answered" | "retained" | "failed";

/**
 * What a held body carries, relative to its door: the door's own kind of
 * reading (schema: a verdict, worktree: a report), the OTHER kind (coord
 * answering out of shape), or no reading at all.
 */
type BodyKind = "own" | "other" | "none";

interface OwnArm {
  readonly name: string;
  readonly kind: OwnKind;
  /** For an answered or retained arm: the body it holds. */
  readonly body?: BodyKind;
  readonly online: boolean | null;
  readonly read: (id: string, now: number) => RawRead;
}

type RawDoor = "schema" | "worktree";

const TOOL: Record<RawDoor, string> = {
  schema: "coord_query_migration_state",
  worktree: "coord_list_worktrees",
};

const VERDICT = {
  coverage: 1,
  credibility: 0.95,
  posterior: 0.9,
  staleness_seconds: 30,
  provenance: "alembic_graph",
  drift_class: "none",
};
const REPORT = { worktrees: 3 };

/** What a body of `body` kind is, for a door: a verdict, a report, or none. */
function bodyShape(door: RawDoor, body: BodyKind): "verdict" | "report" | null {
  if (body === "none") return null;
  const own = door === "schema" ? "verdict" : "report";
  if (body === "own") return own;
  return own === "verdict" ? "report" : "verdict";
}

function rawBody(id: string, body: BodyKind): RawVerdictResponse {
  const door = id as RawDoor;
  const shape = bodyShape(door, body);
  return (
    shape === null
      ? { subspace: id, tool: TOOL[door] }
      : {
          subspace: id,
          tool: TOOL[door],
          verdict: shape === "verdict" ? VERDICT : REPORT,
        }
  ) as RawVerdictResponse;
}

const answeredArm = (name: string, body: BodyKind): OwnArm => ({
  name,
  kind: "answered",
  body,
  online: null,
  read: (id, now) => ({
    data: rawBody(id, body),
    dataUpdatedAt: now - READ_AGE_MS,
  }),
});
const retainedArm = (name: string, body: BodyKind): OwnArm => ({
  name,
  kind: "retained",
  body,
  online: null,
  read: (id, now) => ({
    data: rawBody(id, body),
    dataUpdatedAt: now - READ_AGE_MS,
    isError: true,
    error: rawFailure(id),
    errorUpdatedAt: now - FAIL_AGE_MS,
  }),
});

const OWN_ARMS: readonly OwnArm[] = [
  { name: "not made, online", kind: "unmade", online: true, read: () => ({}) },
  {
    name: "not made, offline",
    kind: "unmade",
    online: false,
    read: () => ({}),
  },
  {
    name: "in flight",
    kind: "in-flight",
    online: null,
    read: () => ({ isLoading: true }),
  },
  answeredArm("answered", "own"),
  answeredArm("answered with no reading", "none"),
  answeredArm("answered with the other kind of reading", "other"),
  retainedArm("failed with an earlier answer held", "own"),
  retainedArm("failed with an earlier answer held that had no reading", "none"),
  retainedArm("failed with an earlier answer of the other kind held", "other"),
  {
    name: "failed with nothing held",
    kind: "failed",
    online: null,
    read: (id, now) => ({
      isError: true,
      error: rawFailure(id),
      errorUpdatedAt: now - FAIL_AGE_MS,
    }),
  },
];

// ---------------------------------------------------------------------------
// The cells.

/**
 * The two modes, the innermost loop of both enumerations (the claim cases and
 * `cells()`), so each case's mode twin is its neighbour.
 */
export const MODES = ["operator", "presenting"] as const;

type Mode = (typeof MODES)[number];

/**
 * Whether coord's catalog is held. It contributes one thing to the drawer:
 * the door shape of a row whose probe cell names none. Unread, such a row's
 * door is unknown, so the drawer reads it raw — even the envelope door.
 */
type Catalog = "held" | "unread";

interface Cell {
  readonly door: Door;
  readonly catalog: Catalog;
  /** The door shape the drawer sees for the row, or `null` when unknown. */
  readonly shape: DoorShape | null;
  readonly probe: ProbeArm;
  /** `null` for an envelope door, which has no raw read. */
  readonly own: OwnArm | null;
  readonly mode: Mode;
}

function cellName(cell: Cell): string {
  const door =
    cell.catalog === "unread" ? `${cell.door} (catalog unread)` : cell.door;
  const own = cell.own ? ` · own read ${cell.own.name}` : "";
  return `${door} · probe ${cell.probe.name}${own} · ${cell.mode}`;
}

/** The door shape the drawer sees: coord's catalog, else the probe's cell. */
function seenShape(door: Door, catalog: Catalog, probe: ProbeArm) {
  if (catalog === "held") return DOOR_SHAPE[door];
  const answer = probe.answer;
  return (answer && answer.cell(door)?.door_shape) ?? null;
}

/**
 * A raw read of a door whose shape is unknown, for the envelope door: coord's
 * twin door does not serve it, so it never answers — the arms that read
 * nothing.
 */
const UNANSWERED_OWN_ARMS = OWN_ARMS.filter((arm) =>
  ["unmade", "in-flight", "failed"].includes(arm.kind)
);

function cells(): Cell[] {
  const out: Cell[] = [];
  for (const door of ["schema", "worktree", "outbound"] as const) {
    for (const catalog of ["held", "unread"] as const) {
      for (const probe of probeArms(door)) {
        const shape = seenShape(door, catalog, probe);
        // A cell that names its door shape reads the same with or without
        // the catalog: those are the "held" cells.
        if (catalog === "unread" && shape !== null) continue;
        const owns: (OwnArm | null)[] =
          shape === "envelope"
            ? [null]
            : door === "outbound"
              ? UNANSWERED_OWN_ARMS
              : [...OWN_ARMS];
        for (const own of owns) {
          // One browser has one online state.
          if (
            own &&
            probe.online !== null &&
            own.online !== null &&
            probe.online !== own.online
          ) {
            continue;
          }
          for (const mode of MODES) {
            out.push({ door, catalog, shape, probe, own, mode });
          }
        }
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// The oracle.

const POINTER = "The Summary above is this drawer's own read of it.";
const LIVE_HEADING = "Live credibility envelope";
const RETAINED_HEADING = "Credibility envelope, as last read";
const RETAINED_LEAD = "As last read, before that failure:";
const PLAIN_POINTER = "The Summary above is this panel's own reading.";
const PLAIN_HEADING = "About this reading";
const PLAIN_RETAINED_HEADING = "About this reading, as last made";

/**
 * The reading the drawer must find in its own read's body, or `null`: the
 * door's declared shape decides (a report door's answer is a report, and a
 * verdict door's answer that is no verdict is no reading); with the shape
 * unknown, the body's own shape does.
 */
function ownReading(cell: Cell): "verdict" | "report" | null {
  const own = cell.own;
  if (!own || (own.kind !== "answered" && own.kind !== "retained")) {
    return null;
  }
  const body = bodyShape(cell.door as RawDoor, own.body!);
  if (body === null) return null;
  if (cell.shape === "report") return "report";
  if (cell.shape === "verdict_wrapper") return body === "verdict" ? body : null;
  return body;
}

/** The drawer's own LATEST read answered with a reading. */
function ownAnswered(cell: Cell): boolean {
  return cell.own?.kind === "answered" && ownReading(cell) !== null;
}

/** Who read the page's live readings, as a chip names it. */
const PROBE_SOURCE: Readonly<Record<Mode, string>> = {
  operator: "coord's live twin probe",
  presenting: "the coordination service's live reading",
};

/** The Status field's label and meaning, for the probe arm and the mode. */
function expectedStatus(cell: Cell): { label: string; meaning: string } {
  const { probe } = cell;
  const presenting = cell.mode === "presenting";
  switch (probe.kind) {
    case "answered":
    case "held": {
      const answer = probe.answer!;
      const held = probe.kind === "held";
      const label = presenting ? answer.plain.label : answer.label;
      const pointer = presenting ? PLAIN_POINTER : POINTER;
      let finding: string;
      if (presenting) {
        finding = held
          ? `The latest live reading failed (the service reported an error), so this is the last answer, not a current status. ${answer.plain.finding}`
          : answer.plain.finding;
      } else {
        finding = held
          ? `Coord's live probe's latest read failed (HTTP 502), so this is its last answer, not a current status: it ${answer.predicate}`
          : `Coord's live probe ${answer.predicate}`;
      }
      return {
        label: held ? `Last answer: ${label}` : label,
        meaning:
          ownAnswered(cell) && answer.notAReading
            ? `${finding} ${pointer}`
            : finding,
      };
    }
    case "unknown": {
      let meaning: string;
      if (presenting) {
        meaning = ownAnswered(cell)
          ? `${probe.plainReason}, so this page has no status for this part; the Summary above is this panel's own reading.`
          : `${probe.plainReason}, so there is no current reading and the state is not known. That is not a failure of the part itself.`;
      } else {
        meaning = ownAnswered(cell)
          ? `${probe.reason}, so this page has no status for this observer; the Summary above is this drawer's own read of it.`
          : `${probe.reason}, so there is no current reading of this observer — its status is unknown, not a failure of the observer.`;
      }
      return { label: "UNKNOWN", meaning };
    }
    case "probing":
      return presenting
        ? {
            label: "Reading…",
            meaning: "The live reading is being made now.",
          }
        : { label: "Probing…", meaning: "Live probe in flight." };
  }
}

function expectStatus(drawer: HTMLElement, cell: Cell) {
  const d = within(drawer);
  const field = d.getByText("Status").parentElement!;
  const meaning = d.getByTestId(
    "digital-twin-drawer-status-meaning"
  ).textContent!;
  const { probe } = cell;
  const expected = expectedStatus(cell);
  expect(field.textContent, "label").toBe(`Status${expected.label}`);
  expect(meaning).toBe(expected.meaning);

  // The dot says what is true now: a last answer's is the ignorance floor.
  const dot =
    probe.kind === "answered"
      ? STATUS_STYLES[probe.answer!.status].dot
      : probe.kind === "probing"
        ? STATUS_STYLES.probing.dot
        : STATUS_STYLES.unknown.dot;
  expect(d.getByTestId("digital-twin-drawer-status-dot").className).toBe(
    `size-2.5 rounded-full ${dot}`
  );

  const chip = d.queryByTestId("digital-twin-drawer-status-provenance");
  // An envelope door's Summary is the probe's answer, dated by the probe.
  const summaryDatesIt =
    cell.shape === "envelope" &&
    (probe.kind === "answered" || probe.kind === "held") &&
    probe.answer!.envelopeProse !== undefined;
  if (probe.statusAge === null || summaryDatesIt) {
    expect(chip, "status chip").toBeNull();
  } else {
    expect(chip?.textContent, "status chip").toBe(
      `source: ${PROBE_SOURCE[cell.mode]} · as of ${probe.statusAge}`
    );
  }
}

/**
 * The lines the Summary must say, in order, the reading it must show, and its
 * envelope's heading and freshness.
 */
interface SummaryExpectation {
  readonly lines: readonly [testId: string, text: string][];
  readonly reading: { prose: string; source: string; age: string } | null;
  readonly heading: string | null;
  readonly freshness: Freshness | null;
}

/** What an answer with no envelope says, `held` after a failed refresh. */
function noEnvelope(presenting: boolean, held: boolean): string {
  if (presenting) {
    return held
      ? "The last answer did not say how far it can be relied on."
      : "The live reading did not say how far it can be relied on.";
  }
  return held
    ? "Its last answer carried no credibility envelope."
    : "The probe returned no credibility envelope.";
}

function envelopeHeading(presenting: boolean, retained: boolean): string {
  if (presenting) return retained ? PLAIN_RETAINED_HEADING : PLAIN_HEADING;
  return retained ? RETAINED_HEADING : LIVE_HEADING;
}

/** The drawer's own reading in words: a report, or a verdict on its row. */
function ownProse(
  cell: Cell,
  kind: "verdict" | "report",
  presenting: boolean
): string {
  if (presenting) {
    const name =
      cell.door === "schema" ? "Database structure" : "Working copies";
    return kind === "report"
      ? "This part answered with a report this page does not score."
      : `${name}: in step, what is there matches what was declared. The reading counts as covering 100% of it, with a trust rating of 95%, and was 30 s old when read.`;
  }
  const name = cell.door.charAt(0).toUpperCase() + cell.door.slice(1);
  return kind === "report"
    ? "coord answers this sub-space with its own report, not a verdict — served, not graded. The raw data below is the report."
    : `${name} is in sync — declared matches actual. Coverage 100%, credibility 95%; its data was 30s stale when read, from alembic_graph.`;
}

/** What the drawer says of its own read while it holds nothing. */
function ownSilence(
  state: "offline" | "online" | "in-flight" | "empty",
  noun: string,
  presenting: boolean
): string {
  switch (state) {
    case "offline":
      return presenting
        ? "This panel's own reading has not been made: this browser is offline."
        : "This drawer's own read of the observer has not been made: this browser is offline.";
    case "online":
      return presenting
        ? "This panel's own reading has not arrived, and none is under way."
        : "This drawer's own read of the observer has not answered, and none is in flight.";
    case "in-flight":
      return presenting
        ? "This panel's own reading is being made…"
        : "This drawer's own read of the observer is in flight…";
    case "empty":
      return presenting
        ? "This panel's own reading came back in a form this page cannot sum up."
        : `This drawer's own read of the observer answered with no ${noun}.`;
  }
}

function expectedSummary(cell: Cell): SummaryExpectation | null {
  const presenting = cell.mode === "presenting";
  if (cell.shape === "envelope") {
    const { probe } = cell;
    if (probe.kind !== "answered" && probe.kind !== "held") return null;
    const held = probe.kind === "held";
    const lines: [string, string][] = held
      ? [
          [
            "digital-twin-drawer-probe-held",
            presenting
              ? "The latest live reading failed (the service reported an error)."
              : "Coord's live probe's latest read failed (HTTP 502).",
          ],
        ]
      : [];
    const said = presenting ? probe.answer!.plain : probe.answer!;
    const prose = said.envelopeProse;
    if (prose === undefined) {
      lines.push([
        "digital-twin-drawer-no-envelope",
        noEnvelope(presenting, held),
      ]);
      return { lines, reading: null, heading: null, freshness: null };
    }
    if (held) lines.push(["digital-twin-drawer-read-retained", RETAINED_LEAD]);
    return {
      lines,
      reading: { prose, source: PROBE_SOURCE[cell.mode], age: PROBE_AGE },
      heading: envelopeHeading(presenting, held),
      freshness: said.envelopeFreshness!,
    };
  }

  const own = cell.own!;
  // What a failure calls it: the door's word, or neither guess.
  const noun =
    cell.shape === "report"
      ? "report"
      : cell.shape === "verdict_wrapper"
        ? "verdict"
        : "verdict or report";
  // Only an answer of the probe's, current or kept, makes the Status a reading.
  const { answer } = cell.probe;
  const statusWasRead = answer !== undefined && answer.status !== "error";
  // Named as the drawer's own read, never left to guess beside the Status.
  const failure: [string, string] = [
    "digital-twin-drawer-read-error",
    presenting
      ? `The details for this panel could not be loaded (the service reported an error).${
          statusWasRead ? " The status below was read separately." : ""
        }`
      : `This drawer's own read of the live ${noun} failed: GET /api/v1/digital-twin/subspace/${cell.door}/raw failed: 502 - upstream.`,
  ];
  const kind = ownReading(cell);
  const reading =
    kind === null
      ? null
      : {
          prose: ownProse(cell, kind, presenting),
          source: presenting
            ? "this panel's own live reading"
            : "this drawer's own read of coord",
          age: READ_AGE,
        };
  // The twin door's verdict reported its age: 30s, as its body says.
  const freshness: Freshness | null =
    kind === "verdict"
      ? { reported: presenting ? "30 s old" : "30s stale" }
      : null;
  const none = { reading: null, heading: null, freshness: null };
  switch (own.kind) {
    case "unmade":
      return {
        lines: [
          [
            "digital-twin-drawer-read-held",
            ownSilence(own.online ? "online" : "offline", noun, presenting),
          ],
        ],
        ...none,
      };
    case "in-flight":
      return {
        lines: [
          [
            "digital-twin-drawer-read-in-flight",
            ownSilence("in-flight", noun, presenting),
          ],
        ],
        ...none,
      };
    case "answered":
      return reading === null
        ? {
            lines: [
              [
                "digital-twin-drawer-read-empty",
                ownSilence("empty", noun, presenting),
              ],
            ],
            ...none,
          }
        : {
            lines: [],
            reading,
            heading:
              kind === "verdict" ? envelopeHeading(presenting, false) : null,
            freshness,
          };
    case "retained":
      return reading === null
        ? { lines: [failure], ...none }
        : {
            lines: [
              failure,
              ["digital-twin-drawer-read-retained", RETAINED_LEAD],
            ],
            reading,
            heading:
              kind === "verdict" ? envelopeHeading(presenting, true) : null,
            freshness,
          };
    case "failed":
      return { lines: [failure], ...none };
  }
}

const LINE_IDS = [
  "digital-twin-drawer-read-held",
  "digital-twin-drawer-read-in-flight",
  "digital-twin-drawer-read-error",
  "digital-twin-drawer-read-empty",
  "digital-twin-drawer-read-retained",
  "digital-twin-drawer-probe-held",
  "digital-twin-drawer-no-envelope",
];

function expectSummary(drawer: HTMLElement, cell: Cell) {
  const d = within(drawer);
  const expected = expectedSummary(cell);
  const box = d.queryByTestId("digital-twin-drawer-summary");
  if (expected === null) {
    expect(box, "no Summary").toBeNull();
    expect(
      d.queryByTestId("digital-twin-drawer-envelope-heading"),
      "no envelope"
    ).toBeNull();
    return;
  }
  expect(box, "a Summary").not.toBeNull();
  // Every line it says about its read, in the order it says them.
  const lines = [...box!.querySelectorAll("[data-testid]")]
    .filter((el) => LINE_IDS.includes(el.getAttribute("data-testid") ?? ""))
    .map((el) => [el.getAttribute("data-testid"), el.textContent]);
  expect(lines, "the Summary's lines").toEqual(expected.lines);

  const reading = d.queryByTestId("digital-twin-drawer-reading");
  const chip = d.queryByTestId("digital-twin-drawer-reading-provenance");
  if (expected.reading === null) {
    expect(reading, "no reading").toBeNull();
    expect(chip, "no reading chip").toBeNull();
  } else {
    expect(reading?.textContent, "reading").toBe(expected.reading.prose);
    expect(chip?.textContent, "reading chip").toBe(
      `source: ${expected.reading.source} · as of ${expected.reading.age}`
    );
  }

  const heading = d.queryByTestId("digital-twin-drawer-envelope-heading");
  const ageLabel =
    cell.mode === "presenting" ? "Age when read" : "Freshness when read";
  if (expected.heading === null) {
    expect(heading, "no envelope heading").toBeNull();
    expect(d.queryByText(ageLabel), "no freshness").toBeNull();
  } else {
    expect(heading?.textContent, "envelope heading").toBe(expected.heading);
    expect(d.queryByText("Freshness")).toBeNull();
    const field = d.getByText(ageLabel).parentElement!;
    const freshness = expected.freshness!;
    if ("reported" in freshness) {
      expect(field.textContent, "freshness").toBe(
        `${ageLabel}${freshness.reported}`
      );
    } else {
      // UNKNOWN on the ignorance floor, saying why — never a plain value.
      expect(field.textContent, "freshness").toBe(`${ageLabel}UNKNOWN`);
      const badge = within(field).getByText("UNKNOWN");
      expect(badge.getAttribute("title"), "why UNKNOWN").toBe(
        freshness.unknown
      );
      for (const token of UNKNOWN_AMBER.split(" ")) {
        expect(badge.classList.contains(token), `floor ${token}`).toBe(true);
      }
    }
  }
}

function expectRawAndTokens(drawer: HTMLElement, cell: Cell) {
  const d = within(drawer);
  const text = drawer.textContent ?? "";
  const token =
    cell.probe.kind === "answered" || cell.probe.kind === "held"
      ? cell.probe.answer!.token
      : undefined;
  if (cell.mode === "presenting") {
    expect(text).not.toMatch(/Raw (verdict|report)|raw data below/i);
    expect(
      d.queryByText("Probe error"),
      "no token while presenting"
    ).toBeNull();
    return;
  }
  // Operator mode: the raw JSON of a reading the drawer read, said as it is.
  const kind = ownReading(cell);
  if (kind !== null) {
    const heading = kind === "report" ? "Raw report" : "Raw verdict";
    expect(d.queryByText(heading), `the "${heading}" heading`).not.toBeNull();
    const tool = TOOL[cell.door as RawDoor];
    expect(d.getByTestId("digital-twin-drawer-raw-caption").textContent).toBe(
      cell.own?.kind === "retained"
        ? `The exact JSON an AI agent received from ${tool}, at this drawer's last read.`
        : `The exact JSON an AI agent receives from ${tool}.`
    );
  } else {
    expect(text).not.toMatch(/Raw (verdict|report)/);
  }
  if (token) {
    expect(d.getByText("Probe error").parentElement?.textContent).toBe(
      `Probe error${token}`
    );
  } else {
    expect(d.queryByText("Probe error")).toBeNull();
  }
}

/** What no sentence in any cell may say. */
function expectNoFalseSentence(drawer: HTMLElement, cell: Cell) {
  const text = drawer.textContent ?? "";
  // A reading is never aged by its own staleness.
  expect(text).not.toMatch(/data is \d/);
  // An age the envelope door did not report is never called live: coord
  // means a missing staleness as live only of a DriftVerdict. And an age it
  // did serve dates its worst bucket, never the whole reading.
  if (cell.shape === "envelope") {
    expect(text, "envelope age").not.toMatch(
      /live when read|(Freshness|Age) when read\s*live|its data was/
    );
  }
  // An age that is UNKNOWN never blames coord: coord dates every bucket.
  expect(text, "no blame").not.toMatch(/coord reported no age/i);
  // Nothing points at a report the drawer may not show.
  expect(text).not.toMatch(/open the drawer/i);
  const presenting = cell.mode === "presenting";
  // The plain heading opens the kept reading's too, which is not a live one.
  const liveHeadings = presenting
    ? (text.match(/About this reading(?!, as last made)/g) ?? []).length
    : text.split(LIVE_HEADING).length - 1;
  const currentReading =
    (cell.own?.kind === "answered" && ownReading(cell) === "verdict") ||
    (cell.shape === "envelope" &&
      cell.probe.kind === "answered" &&
      cell.probe.answer!.envelopeProse !== undefined);
  expect(liveHeadings, "Live heading").toBe(currentReading ? 1 : 0);
  const pointer = text.includes(
    presenting
      ? "Summary above is this panel's own reading"
      : "this drawer's own read of it"
  );
  expect(pointer, "pointer").toBe(
    ownAnswered(cell) &&
      (cell.probe.kind === "unknown" ||
        ((cell.probe.kind === "answered" || cell.probe.kind === "held") &&
          cell.probe.answer!.notAReading))
  );
  if (ownAnswered(cell)) expect(text).not.toMatch(/no current reading/);
  expect(text.includes("Last answer:"), "last answer").toBe(
    cell.probe.kind === "held"
  );
}

/**
 * Rows the page does not probe: a manifest claim, whatever the probe holds.
 * Their drawer reads no probe answer, so no probe state may reach it.
 */
const CLAIMS = [
  {
    id: "gates",
    label: "Built · ask it",
    meaning:
      "Built — a coord tool answers it; ask it in Ask the Twin (Completeness tab). Not probed on this page.",
    plain: {
      label: "Not asked here",
      meaning:
        "Listed as answering when an operator or an agent asks. This page did not ask, so its state is not known here.",
    },
  },
  {
    id: "flow",
    label: "Not built",
    meaning: "Enumerated in the taxonomy but no observer exists yet.",
    plain: {
      label: "Not watched yet",
      meaning:
        "The twin cannot read this part yet. This says nothing about the part itself.",
    },
  },
] as const;

/** The probe states a claim row is checked under: one of each kind. */
const CLAIM_PROBE_ARMS = probeArms("schema").filter((arm) =>
  [
    "answered implemented",
    "held implemented after a failed refresh",
    "failed with nothing held",
    "degraded: coord unreachable",
    "held by react-query, offline",
    "in flight",
  ].includes(arm.name)
);

const UNOBSERVED = {
  unobservable:
    "the SubspaceDetail.matrix slice files mock @qontinui/ui-bridge/react",
} as const;

// ---------------------------------------------------------------------------
// The cases, and the slices that run them.

type Claim = (typeof CLAIMS)[number];

/** A row the page does not probe, under one probe state, in one mode. */
interface ClaimCase {
  readonly kind: "claim";
  /** The test's name. */
  readonly name: string;
  readonly mode: Mode;
  readonly claim: Claim;
  readonly probe: ProbeArm;
}

/** One cell, in its mode. */
interface CellCase {
  readonly kind: "cell";
  /** The test's name. */
  readonly name: string;
  readonly mode: Mode;
  readonly cell: Cell;
}

/** One test the matrix registers. */
export type MatrixCase = ClaimCase | CellCase;

function claimCases(): ClaimCase[] {
  const out: ClaimCase[] = [];
  for (const claim of CLAIMS) {
    for (const probe of CLAIM_PROBE_ARMS) {
      for (const mode of MODES) {
        out.push({
          kind: "claim",
          name: `${claim.id} · probe ${probe.name} · ${mode}`,
          mode,
          claim,
          probe,
        });
      }
    }
  }
  return out;
}

/**
 * Every case, in the order the whole file registered them: the claim cases,
 * then the cells. Mode is the innermost loop of both, so each run of
 * `MODES.length` cases from the start is one case in every mode.
 */
export const MATRIX_CASES: readonly MatrixCase[] = [
  ...claimCases(),
  ...cells().map(
    (cell): CellCase => ({
      kind: "cell",
      name: cellName(cell),
      mode: cell.mode,
      cell,
    })
  ),
];

/** The slice files, one row per file name, and the `k` each runs. */
export const MATRIX_SLICES: readonly {
  readonly file: string;
  readonly k: number;
}[] = [
  { file: "SubspaceDetail.matrix.1.test.tsx", k: 1 },
  { file: "SubspaceDetail.matrix.2.test.tsx", k: 2 },
  { file: "SubspaceDetail.matrix.3.test.tsx", k: 3 },
  { file: "SubspaceDetail.matrix.4.test.tsx", k: 4 },
];

/**
 * The cases the slice file `fileName` runs: each case of
 * {@link MATRIX_CASES} whose pair, `Math.floor(index / MODES.length)`, is
 * `k - 1` modulo the number of slices. A case shares its pair with its mode
 * twin, so the two run in one slice. Taking the index itself modulo the
 * slices would split them, and put every operator case in two slices and
 * every slower presenting case in the other two. Throws on a name
 * {@link MATRIX_SLICES} does not hold.
 */
export function matrixSliceCases(fileName: string): readonly MatrixCase[] {
  const slice = MATRIX_SLICES.find((row) => row.file === fileName);
  if (slice === undefined) {
    throw new Error(
      `${fileName} is not a SubspaceDetail.matrix slice file: MATRIX_SLICES names ${MATRIX_SLICES.map((row) => row.file).join(", ")}`
    );
  }
  return MATRIX_CASES.filter(
    (_, index) =>
      Math.floor(index / MODES.length) % MATRIX_SLICES.length === slice.k - 1
  );
}

/**
 * Register the slice file `fileName` over `state`, the object it hoists and
 * its mocks read: the whole file's hooks, then exactly the list
 * {@link matrixSliceCases} returns for it, under the whole file's two
 * `describe` blocks and with its test names.
 */
export function runMatrixSlice(state: MatrixState, fileName: string): void {
  const claims: ClaimCase[] = [];
  const cellCases: CellCase[] = [];
  for (const c of matrixSliceCases(fileName)) {
    switch (c.kind) {
      case "claim":
        claims.push(c);
        break;
      case "cell":
        cellCases.push(c);
        break;
      default: {
        // A new kind of case needs a `describe` here; without one it would
        // run nowhere while the census, which reads the lists, still passed.
        const unregistered: never = c;
        throw new Error(
          `no describe block runs ${JSON.stringify(unregistered)}`
        );
      }
    }
  }

  // Each test starts from coord's catalog declaring every row, no raw read
  // and the browser online, as in the whole file: a claim case never sets the
  // catalog, a cell with no raw read of its own leaves the last test's in
  // place, and an offline arm leaves the browser offline. Without these hooks
  // a test would start from whatever the test before it left, and in a slice
  // that is not the test that preceded it in the whole file.
  beforeEach(() => {
    state.catalog = catalogDeclaring(MANIFEST_SNAPSHOT_IDS);
    state.raw = {};
  });

  afterEach(() => {
    onlineManager.setOnline(true);
  });

  describe("the drawer of a row the page does not probe, in every state of the probe", () => {
    for (const c of claims) {
      it(c.name, () => checkClaimCase(state, c));
    }
  });

  describe("the sub-space drawer in every state of the reads behind it", () => {
    for (const c of cellCases) {
      it(c.name, () => checkCellCase(state, c.cell));
    }
  });
}

/** A claim case's test: the drawer of a row the page does not probe. */
function checkClaimCase(
  state: MatrixState,
  { claim, probe, mode }: ClaimCase
): void {
  state.probe = probe.arrange("schema", Date.now());
  onlineManager.setOnline(probe.online ?? true);
  const view =
    mode === "presenting"
      ? renderInPresentationMode(<CoverageMatrix />, {
          uiBridge: UNOBSERVED,
        })
      : render(<CoverageMatrix />);
  fireEvent.click(screen.getByTestId(`digital-twin-cell-${claim.id}`));
  const drawer = screen.getByRole("dialog");
  const d = within(drawer);
  const said = mode === "presenting" ? claim.plain : claim;
  expect(d.getByText("Status").parentElement?.textContent).toBe(
    `Status${said.label}`
  );
  expect(d.getByTestId("digital-twin-drawer-status-meaning").textContent).toBe(
    said.meaning
  );
  // A claim has no reading to date, and nothing read to summarize.
  expect(d.queryByTestId("digital-twin-drawer-status-provenance")).toBeNull();
  expect(d.queryByTestId("digital-twin-drawer-summary")).toBeNull();
  expect(d.queryByTestId("digital-twin-drawer-envelope-heading")).toBeNull();
  expect(drawer.textContent).not.toMatch(
    /Last answer|no current reading|(drawer|panel)'s own read|Probe error|Raw (verdict|report)/
  );
  if (mode === "presenting") {
    expectPresentationSafe(view as ReturnType<typeof renderInPresentationMode>);
  }
}

/** A cell's test: the sub-space drawer in one state of the reads behind it. */
function checkCellCase(state: MatrixState, cell: Cell): void {
  const now = Date.now();
  state.catalog =
    cell.catalog === "held"
      ? catalogDeclaring(MANIFEST_SNAPSHOT_IDS)
      : { entries: [], total: 0, coord_error: "coord unreachable" };
  state.probe = cell.probe.arrange(cell.door, now);
  if (cell.own) {
    state.raw = { [cell.door]: cell.own.read(cell.door, now) };
  }
  const online = cell.probe.online ?? cell.own?.online ?? true;
  onlineManager.setOnline(online);

  const view =
    cell.mode === "presenting"
      ? renderInPresentationMode(<CoverageMatrix />, {
          uiBridge: UNOBSERVED,
        })
      : render(<CoverageMatrix />);
  fireEvent.click(screen.getByTestId(`digital-twin-cell-${cell.door}`));
  const drawer = screen.getByRole("dialog");

  expectStatus(drawer, cell);
  expectSummary(drawer, cell);
  expectRawAndTokens(drawer, cell);
  expectNoFalseSentence(drawer, cell);
  if (cell.mode === "presenting") {
    expectPresentationSafe(view as ReturnType<typeof renderInPresentationMode>);
  }
}
