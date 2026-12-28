"use client";

/**
 * The three reads `/admin/coord/overlord` runs, each failing on its own:
 *
 * - {@link useChainSet} — every chain matching a fixed query (the page reads
 *   the whole ledger, unfiltered), paged by `readChainSet`. It keeps its last
 *   good answer across a failed refresh, which the page then shows as stale.
 * - {@link useLedgerPage} — one page of the full ledger under the operator's
 *   filters. The answer is STAMPED with the query that produced it and the
 *   rows are derived from whether the stamp still matches, so a filter change
 *   never shows the previous filters' rows under the new filter chrome (style
 *   guide R6, "A filter set is a list route's param"). Its reload reads the
 *   query on screen, never the one its caller saw: a label write re-reads
 *   with the reload it held when its POST began, and the operator may have
 *   paged or re-filtered since.
 * - {@link useStopShortDocument} — the served `success_metric/stop-short-rate`
 *   document, read for its state and never for a number.
 *
 * Each read carries a sequence guard: only the newest request may land. A
 * reload resolves only once the NEWEST read has landed ({@link useNewestRead}),
 * so a caller awaiting one (a label write's re-read) is never released by a
 * later read superseding it: Refresh pressed mid-re-read, or a filter change.
 */

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { operationsErrorMessage } from "@/lib/api/operations/base";
import { fetchPromptDocument } from "@/lib/api/operations/coordPromptDocuments";
import {
  listOverlordInterventions,
  type OverlordInterventionsPage,
  type OverlordInterventionsQuery,
} from "@/lib/api/operations/overlordInterventions";
import {
  MALFORMED_SENTENCE,
  STOP_SHORT_DOCUMENT,
  readChainSet,
  readLedgerPage,
  readStopShortDocument,
  type ChainSet,
  type StopShortReading,
} from "../_lib/overlordLedger";

/**
 * The sequence guard every read here carries. `run(read)` numbers the read
 * and hands it `isNewest`, which it checks before it lands anything. The
 * promise `run` returns settles only once the newest read in flight has: a
 * read a later one superseded lands nothing, so resolving when IT settled
 * would release its caller with no read landed since the caller began (a
 * label write would re-enable the label buttons over the rows it moved).
 * `read` must not reject: each read here catches its own failure.
 */
function useNewestRead(): (
  read: (isNewest: () => boolean) => Promise<void>
) => Promise<void> {
  const reqRef = useRef(0);
  const latestRef = useRef<Promise<void>>(Promise.resolve());
  return useCallback(async (read) => {
    const req = ++reqRef.current;
    latestRef.current = read(() => reqRef.current === req);
    let settled: Promise<void>;
    do {
      settled = latestRef.current;
      await settled;
    } while (settled !== latestRef.current);
  }, []);
}

export interface ChainSetRead {
  /** The last good answer, kept across a failed refresh. */
  set: ChainSet | null;
  loaded: boolean;
  /** The latest read failed. */
  failed: boolean;
  failure: string | null;
  reload: () => Promise<void>;
}

/** `base` must be stable (a module constant): a new object re-reads. */
export function useChainSet(base: OverlordInterventionsQuery): ChainSetRead {
  const [set, setSet] = useState<ChainSet | null>(null);
  const [failed, setFailed] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const run = useNewestRead();

  const reload = useCallback(
    () =>
      run(async (isNewest) => {
        try {
          const next = await readChainSet(base, listOverlordInterventions);
          if (!isNewest()) return;
          setSet(next);
          setFailed(false);
          setFailure(null);
        } catch (e) {
          if (!isNewest()) return;
          setFailed(true);
          setFailure(operationsErrorMessage(e));
        }
      }),
    [base, run]
  );

  useEffect(() => {
    void reload();
  }, [reload]);

  return { set, loaded: set !== null, failed, failure, reload };
}

export interface LedgerPageRead {
  /** The page read for the CURRENT query, or `null` when none has landed. */
  page: OverlordInterventionsPage | null;
  loaded: boolean;
  /** The latest read for the current query failed. */
  failed: boolean;
  failure: string | null;
  reload: () => Promise<void>;
}

export function useLedgerPage(
  query: OverlordInterventionsQuery
): LedgerPageRead {
  const key = JSON.stringify(query);
  // The CURRENT query's key. A reload reads its query from here, not from its
  // closure, so a reload held across a filter or page change (a label write
  // re-reads with the one it had when its POST began) reads and stamps the
  // query on screen. Read from the closure, it would take the sequence guard
  // from the current query's read and land an answer stamped with a query no
  // longer shown, leaving the section loading with nothing in flight. It is
  // set in a layout effect, not during render, so a render React discards
  // never leaves it naming a query that did not reach the screen; layout
  // effects run before the read effect below, so a new query's first read
  // sees it.
  const keyRef = useRef(key);
  useLayoutEffect(() => {
    keyRef.current = key;
  }, [key]);
  const [answer, setAnswer] = useState<{
    key: string;
    page: OverlordInterventionsPage;
  } | null>(null);
  const [failure, setFailure] = useState<{
    key: string;
    sentence: string;
  } | null>(null);
  const run = useNewestRead();

  const reload = useCallback(
    () =>
      run(async (isNewest) => {
        const stamp = keyRef.current;
        // The key is the query: reading it back keeps the ref on one string.
        const stamped = JSON.parse(stamp) as OverlordInterventionsQuery;
        try {
          const page = readLedgerPage(await listOverlordInterventions(stamped));
          if (!isNewest()) return;
          if (!page) {
            setFailure({ key: stamp, sentence: MALFORMED_SENTENCE });
            return;
          }
          setAnswer({ key: stamp, page });
          setFailure(null);
        } catch (e) {
          if (!isNewest()) return;
          setFailure({ key: stamp, sentence: operationsErrorMessage(e) });
        }
      }),
    [run]
  );

  // A new query reads at once; `reload` itself never changes.
  useEffect(() => {
    void reload();
  }, [key, reload]);

  const loaded = answer?.key === key;
  const failed = failure?.key === key;
  return {
    page: loaded && answer ? answer.page : null,
    loaded,
    failed,
    failure: failed && failure ? failure.sentence : null,
    reload,
  };
}

export interface StopShortRead {
  reading: StopShortReading | null;
  loaded: boolean;
  failed: boolean;
  failure: string | null;
  reload: () => Promise<void>;
}

export function useStopShortDocument(): StopShortRead {
  const [reading, setReading] = useState<StopShortReading | null>(null);
  const [failed, setFailed] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const run = useNewestRead();

  const reload = useCallback(
    () =>
      run(async (isNewest) => {
        try {
          const doc = await fetchPromptDocument(
            STOP_SHORT_DOCUMENT.kind,
            STOP_SHORT_DOCUMENT.name
          );
          if (!isNewest()) return;
          setReading(readStopShortDocument(doc));
          setFailed(false);
          setFailure(null);
        } catch (e) {
          if (!isNewest()) return;
          setFailed(true);
          setFailure(operationsErrorMessage(e));
        }
      }),
    [run]
  );

  useEffect(() => {
    void reload();
  }, [reload]);

  return { reading, loaded: reading !== null, failed, failure, reload };
}
