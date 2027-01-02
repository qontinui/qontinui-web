/**
 * The web server as the tests of this folder see it: one plan, each part with
 * an answer, an error status, or no answer yet.
 */

import { vi } from "vitest";
import { listOf, record, SLUG } from "./testData";
import type {
  GateRow,
  PlanProgressAnswer,
  PlanProgressInput,
  PlanRow,
  PlansProgressAnswer,
  PlansView,
} from "./types";

/** A page that is this wide; `vi.unstubAllGlobals()` takes it back. */
export function pageOfWidth(width: number) {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly told: (entries: unknown[]) => void) {}
      observe() {
        this.told([{ contentRect: { width } }]);
      }
      disconnect() {}
    }
  );
}

/** The read stays open. */
export const WAITS = "waits for ever";

/** An error of the server, by its status. */
export class Fails {
  constructor(readonly status: number) {}
}

type Answer<T> = T | Fails | typeof WAITS;

export interface TestServer {
  plan: Answer<Record<string, unknown>>;
  gates: Answer<{ gates: GateRow[]; total?: number; truncated?: boolean }>;
  progress: Answer<PlanProgressAnswer>;
  /** The sessions that the list of plans names for this plan; null when the
   *  list leaves the plan out. */
  liveSessions: Answer<Record<string, unknown>[] | null>;
  questions: Record<string, Answer<Record<string, unknown>>>;
  /** The plan's text; null when the library holds none. */
  text: Answer<string | null>;
  /** Coord's lists of plans; a view that is missing answers 404. */
  lists: Partial<Record<PlansView, Answer<PlansProgressAnswer>>>;
  /** The plans that coord's list knows by name; null answers 404. */
  byName: Answer<PlanRow[] | null>;
  /** The plans with the status "blocked". */
  blocked: Answer<Record<string, unknown>[]>;
  /** The own answers of other plans than `SLUG`. */
  others: Record<string, Answer<Record<string, unknown>>>;
  /** What Home reads. */
  projectState: Answer<unknown>;
  /** The addresses that answer 502, whatever the parts above say. */
  fails: (address: string) => boolean;
  /** Every address that was asked for, in order. */
  asked: string[];
}

/** A plan's own answer, made from what the builders of `testData` give. */
export function planAnswer(
  more: Partial<PlanProgressInput> = {},
  rest: Record<string, unknown> = {}
): Record<string, unknown> {
  const { unit, history, documentStatus } =
    more.record?.state === "read" ? more.record.value : record();
  return {
    work_unit: unit,
    recent_history: history,
    document_status: documentStatus,
    document_status_read: true,
    citations: more.citations?.state === "read" ? more.citations.value : [],
    ...(more.citations?.state === "not_read" && { citations_error: "timeout" }),
    ...(more.proof?.state === "not_read" && { delivery_error: "timeout" }),
    delivery:
      more.proof?.state === "read"
        ? more.proof.value
        : more.proof
          ? null
          : {
              phases_declared_indices: [1, 2, 3, 4],
              phases_delivered: [1],
              phases_attested: [],
              phases_remaining: [2, 3, 4],
            },
    ...rest,
  };
}

/** Everything answers, nothing waits, and coord's read is not served yet. */
export function testServer(more: Partial<TestServer> = {}): TestServer {
  return {
    plan: planAnswer(),
    gates: { gates: [] },
    progress: new Fails(404),
    liveSessions: [],
    questions: {},
    text: null,
    lists: {},
    byName: null,
    blocked: [],
    others: {},
    projectState: new Fails(404),
    fails: () => false,
    asked: [],
    ...more,
  };
}

const DOCUMENT_ID = "10000000-0000-4000-8000-000000000001";

function listFor(s: TestServer, asked: URLSearchParams): unknown {
  const view = asked.get("view") as PlansView | null;
  if (view !== null) return s.lists[view] ?? new Fails(404);
  if (s.byName === null) return new Fails(404);
  if (!Array.isArray(s.byName)) return s.byName;
  const slugs = asked.get("slugs")?.split(",") ?? [];
  const found = s.byName.filter((row) => slugs.includes(row.slug));
  return {
    ...listOf("stopped", found),
    view: null,
    not_found: slugs.filter((slug) => !found.some((r) => r.slug === slug)),
  };
}

function answerTo(s: TestServer, url: URL): unknown {
  const path = url.pathname.replace("/api/v1/", "");
  const named = (slug: string) => path === `operations/plans/${slug}`;
  if (named(SLUG)) return s.plan;
  if (path === `operations/plans/${SLUG}/progress`) return s.progress;
  if (path === "operations/plans/progress") return listFor(s, url.searchParams);
  if (path === "operations/project-state") return s.projectState;
  const other = s.others[path.replace("operations/plans/", "")];
  if (other !== undefined) return other;
  if (path === "operations/gates/list")
    return s.gates instanceof Fails || s.gates === WAITS
      ? s.gates
      : {
          ...s.gates,
          gates: s.gates.gates.map((g) => ({ work_unit_slug: SLUG, ...g })),
        };
  if (path === "operations/plans" && url.searchParams.has("status"))
    return Array.isArray(s.blocked) ? { work_units: s.blocked } : s.blocked;
  if (path === "operations/plans")
    return Array.isArray(s.liveSessions)
      ? { work_units: [{ slug: SLUG, live_sessions: s.liveSessions }] }
      : (s.liveSessions ?? { work_units: [] });
  if (path.startsWith("operations/agent-questions/"))
    return s.questions[path.split("/").pop() ?? ""] ?? new Fails(404);
  const held = typeof s.text === "string" && s.text !== WAITS;
  if (path === "plan-library")
    return held || s.text === null
      ? { items: held ? [{ id: DOCUMENT_ID, slug: SLUG }] : [] }
      : s.text;
  if (path === `plan-library/${DOCUMENT_ID}`)
    return { id: DOCUMENT_ID, slug: SLUG, title: "A plan", body: s.text };
  return new Fails(404);
}

/** Stands in for `httpClient`. */
export function httpClientOf(server: () => TestServer) {
  async function fetch(address: string): Promise<Response> {
    const s = server();
    s.asked.push(address);
    // A test can hand over a promise, and settle it when it likes.
    const answer = s.fails(address)
      ? new Fails(502)
      : await answerTo(s, new URL(address, "http://web.test"));
    if (answer === WAITS) return new Promise(() => {});
    return answer instanceof Fails
      ? new Response('{"error":"it_failed"}', { status: answer.status })
      : new Response(JSON.stringify(answer));
  }
  return {
    fetch,
    async get(address: string): Promise<unknown> {
      const res = await fetch(address);
      if (!res.ok) throw new Error(`GET ${address} failed: ${res.status} - `);
      return res.json();
    },
  };
}
