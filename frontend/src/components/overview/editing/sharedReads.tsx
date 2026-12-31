"use client";

/**
 * Reads the blocks of one document share (plan
 * `2026-11-07-interactive-stakeholder-reports-in-the-project-overview` D2).
 *
 * The overview's read hooks — `useResourceList`, `useResourceRecord`, the
 * Timeline's `useSchedule`, `overview-kpi`'s work counts — keep no cache of
 * their own. On a page that costs nothing: each read there belongs to one
 * component. A document is different: three `overview-kpi work-*` blocks on
 * the Summary would each read coord's project state, and two forecast
 * figures would each read the schedule.
 *
 * Inside a {@link SharedReadsBoundary} — `MarkdownView` mounts one per
 * document, in the style of `ReportSourceBoundary` — a hook hands its read to
 * {@link useSharedRead}'s `share` under a key naming the whole request, and a
 * read already made for that key is shared instead of made again. N blocks
 * make one read per distinct request.
 *
 * - A read is shared while it is in flight and after it lands, for the life
 *   of the document, as `ReportSourceBoundary` keeps a report.
 * - A series of reads under one `scope` keeps only its latest.
 * - A read that FAILS is forgotten once it settles: the blocks waiting on it
 *   all see the failure, and the next block that asks reads again rather
 *   than inheriting it.
 * - The key carries everything the read depends on — the route, its
 *   parameters, the project (the one on screen and the one the request is
 *   pinned to), the hook's reload counter — so a project switch or a reload is
 *   a new read, never a stale one, and a read made for one project is never
 *   handed to another's view.
 * - Reads under one `scope` keep only the latest: storing a new one evicts
 *   the previous, so a series of timed re-reads does not grow the document's
 *   memory, while each window still dedupes across blocks.
 * - Outside a boundary, `share` simply makes the read: a page's own reads are
 *   unchanged.
 */

import {
  createContext,
  useContext,
  useMemo,
  useRef,
  type ReactNode,
} from "react";

/**
 * Make `load`'s read, or share the one already made under `key`.
 *
 * `scope` names a series of requests where only the latest matters (a
 * schedule re-read every minute under a new key): storing a read evicts the
 * one the scope held before, so a document that stays open does not keep one
 * settled read per interval for its whole life.
 */
export type ShareRead = <T>(
  key: readonly unknown[],
  load: () => Promise<T>,
  scope?: string
) => Promise<T>;

const readDirectly: ShareRead = (_key, load) => load();

const SharedReadsContext = createContext<ShareRead | null>(null);

function SharedReads({ children }: { children: ReactNode }) {
  const reads = useRef(new Map<string, Promise<unknown>>());
  const scopes = useRef(new Map<string, string>());
  const share = useMemo<ShareRead>(() => {
    function shareRead<T>(
      key: readonly unknown[],
      load: () => Promise<T>,
      scope?: string
    ): Promise<T> {
      const id = JSON.stringify(key);
      const known = reads.current.get(id);
      if (known) return known as Promise<T>;
      const read = load();
      reads.current.set(id, read);
      if (scope !== undefined) {
        const previous = scopes.current.get(scope);
        if (previous !== undefined && previous !== id) {
          reads.current.delete(previous);
        }
        scopes.current.set(scope, id);
      }
      read.catch(() => {
        if (reads.current.get(id) === read) reads.current.delete(id);
        if (scope !== undefined && scopes.current.get(scope) === id) {
          scopes.current.delete(scope);
        }
      });
      return read;
    }
    return shareRead;
  }, []);
  return (
    <SharedReadsContext.Provider value={share}>
      {children}
    </SharedReadsContext.Provider>
  );
}

/**
 * Lets the reads below it be shared, unless a boundary above already does.
 * `MarkdownView` mounts one per document.
 */
export function SharedReadsBoundary({ children }: { children: ReactNode }) {
  const enclosing = useContext(SharedReadsContext);
  if (enclosing) return <>{children}</>;
  return <SharedReads>{children}</SharedReads>;
}

/** The enclosing document's `share`, or one that reads directly. */
export function useSharedRead(): ShareRead {
  return useContext(SharedReadsContext) ?? readDirectly;
}
