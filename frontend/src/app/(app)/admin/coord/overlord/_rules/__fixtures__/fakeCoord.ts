/**
 * Coord with one policy, in memory: its rows, the text it writes from them, and a
 * version of that text for every change. For tests only:
 *
 *   vi.mock("@/lib/api/operations/coordPromptDocuments", async () => {
 *     const { routes } = await import("../__fixtures__/fakeCoord");
 *     return routes;
 *   });
 */

import type * as client from "@/lib/api/operations/coordPromptDocuments";
import type {
  Clause,
  ClauseCreate,
  ClauseUpdate,
  PromptDocument,
  PromptDocumentVersion,
} from "../../../prompt-documents/types";
import { versionOf } from "./documents";
import type { Written } from "./documents";

type Route = "read" | "clauses" | "versions" | "version" | "create" | "update";

interface Failure {
  route: Route;
  error: Error;
  /** How many requests to this route are answered before the one that fails. */
  after: number;
  /** Coord did what the request asks, and only the answer is missing. */
  applied: boolean;
}

let preamble = "";
let rows: Clause[] = [];
let versions: PromptDocumentVersion[] = [];
let absent = false;
let requests: { route: Route; tenant?: string | null; sent?: unknown }[] = [];
let failures: Failure[] = [];
let held = new Map<Route, Promise<void>>();

/** Version n is written on day n of January 2027, at ten. */
function cut(written?: Partial<Written>): void {
  const number = versions.length + 1;
  const at = new Date(Date.UTC(2027, 0, number, 10)).toISOString();
  versions.push(versionOf(number, preamble, rows, { at, ...written }));
}

function patch(
  id: string,
  fields: Partial<Clause>,
  written?: Partial<Written>
): void {
  rows = rows.map((row) =>
    row.clause_id === id ? { ...row, ...fields } : row
  );
  cut(written);
}

/** What `httpClient` throws for an answer that is not a success. */
export function httpError(status: number, body: unknown = {}): Error {
  return new Error(`GET /x failed: ${status} - ${JSON.stringify(body)}`);
}

/** Answers one request with `result`, which also does what a write asks for. */
async function answer<T>(
  route: Route,
  pin: client.TenantPin | undefined,
  result: () => T,
  sent?: unknown
): Promise<T> {
  requests.push({ route, tenant: pin?.tenant, ...(sent ? { sent } : {}) });
  const release = held.get(route);
  held.delete(route);
  if (release) await release;
  const here = failures.filter((f) => f.route === route);
  const failure = here.find((f) => f.after === 0);
  failures = failures.filter((f) => f !== failure);
  for (const later of here) later.after -= 1;
  if (failure && !failure.applied) throw failure.error;
  if (absent) throw httpError(404);
  const value = result();
  if (failure) throw failure.error;
  return value;
}

const newest = () => versions[versions.length - 1];

export const routes = {
  fetchPromptDocument: (_kind, _name, pin) =>
    answer(
      "read",
      pin,
      () =>
        ({
          body: newest()?.body ?? "",
          attrs: { preamble },
          current_version: versions.length,
          updated_at: newest()?.created_at,
        }) as PromptDocument
    ),
  listPromptDocumentClauses: (_kind, _name, pin) =>
    answer("clauses", pin, () => ({ clauses: structuredClone(rows) })),
  listPromptDocumentVersions: (_kind, _name, pin) =>
    answer("versions", pin, () => ({
      document_id: "document",
      kind: "policy" as const,
      name: "",
      current_version: versions.length,
      versions: structuredClone(versions),
      total: versions.length,
    })),
  fetchPromptDocumentVersion: (_kind, _name, number, pin) =>
    answer("version", pin, () => {
      const version = versions.find((v) => v.version_number === number);
      if (!version) throw httpError(404);
      return version;
    }),
  createPromptDocumentClause: (_kind, _name, clause, pin) =>
    answer(
      "create",
      pin,
      () => {
        const row = clause as ClauseCreate;
        rows = [...rows, { ...row, position: rows.length, source: null }];
        cut();
      },
      clause
    ),
  updatePromptDocumentClause: (_kind, _name, id, update: ClauseUpdate, pin) =>
    answer("update", pin, () => patch(id, update), { id, ...update }),
} satisfies Partial<typeof client>;

export const coord = {
  /** Starts again with this document, in its first version. */
  serve(text: string, clauses: readonly Clause[]): void {
    preamble = text;
    rows = clauses.map((row, position) => ({ ...row, position }));
    versions = [];
    absent = false;
    requests = [];
    failures = [];
    held = new Map();
    cut();
  },
  serveNothing(): void {
    absent = true;
  },
  /** Somebody else changes a row. */
  edit: patch,
  remove(id: string, written?: Partial<Written>): void {
    rows = rows.filter((row) => row.clause_id !== id);
    cut(written);
  },
  /** Holds the document as text alone, as before its first clause was written. */
  dropRows(): void {
    rows = [];
  },
  /** One request to `route` fails: the next one, unless `how` says otherwise. */
  failOnce(
    route: Route,
    error: Error,
    how: Partial<Pick<Failure, "after" | "applied">> = {}
  ): void {
    failures.push({ route, error, after: 0, applied: false, ...how });
  },
  /** The next request to `route` waits until the test calls what this gives back. */
  hold(route: Route): () => void {
    let release = () => {};
    held.set(route, new Promise((resolve) => (release = resolve)));
    return release;
  },
  requests: () => requests,
  /** What was sent to change the document, in order. */
  sent: () => requests.flatMap((r) => (r.sent ? [r.sent] : [])),
};
