/**
 * The ledger reads' sequence guard as a caller sees it: a reload a later one
 * superseded does not resolve until that later read has landed. A label write
 * awaits its re-read before it re-enables the label buttons, and Refresh is
 * not disabled while it does, so a re-read released early would re-enable
 * them over the rows the write moved.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { wireEntry, wirePage, wireRow } from "../__fixtures__/ledger";

const listInterventions = vi.fn();
const postLabel = vi.fn();
vi.mock("@/lib/api/operations/overlordInterventions", () => ({
  listOverlordInterventions: (query: unknown) => listInterventions(query),
  postOverlordLabel: (body: unknown) => postLabel(body),
}));
vi.mock("@/lib/api/operations/coordPromptDocuments", () => ({
  fetchPromptDocument: vi.fn(),
}));

import {
  classLabelBody,
  DEFAULT_LEDGER_FILTERS,
  ledgerQuery,
} from "../_lib/overlordLedger";
import { useLabelWrites } from "./useLabelWrites";
import { useLedgerPage } from "./useLedgerReads";

const QUERY = ledgerQuery(DEFAULT_LEDGER_FILTERS, 0);

/** A ledger page of one chain whose intervention id starts with `prefix`. */
function page(prefix: string) {
  return wirePage([
    wireEntry([
      wireRow({ intervention_id: `${prefix}-0000-4000-8000-000000000000` }),
    ]),
  ]);
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function shown(result: {
  current: { page: { interventions: { intervention_id: string }[] } | null };
}): string | undefined {
  return result.current.page?.interventions[0]?.intervention_id.slice(0, 8);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("a superseded ledger reload", () => {
  it("resolves only once the read that superseded it has landed", async () => {
    listInterventions.mockResolvedValueOnce(page("00000000"));
    const { result } = renderHook(() => useLedgerPage(QUERY));
    await waitFor(() => expect(result.current.loaded).toBe(true));

    const first = deferred<unknown>();
    const second = deferred<unknown>();
    listInterventions
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    let firstDone = false;
    act(() => {
      void result.current.reload().then(() => {
        firstDone = true;
      });
    });
    act(() => {
      void result.current.reload();
    });

    // The first read answers, superseded: it lands nothing, and its caller
    // is not released with nothing landed since it began.
    await act(async () => {
      first.resolve(page("11111111"));
    });
    expect(firstDone).toBe(false);
    expect(shown(result)).toBe("00000000");

    await act(async () => {
      second.resolve(page("22222222"));
    });
    await waitFor(() => expect(firstDone).toBe(true));
    expect(shown(result)).toBe("22222222");
  });

  it("keeps the label buttons disabled when Refresh supersedes a write's re-read", async () => {
    listInterventions.mockResolvedValueOnce(page("00000000"));
    const { result } = renderHook(() => {
      const ledger = useLedgerPage(QUERY);
      const writes = useLabelWrites(ledger.reload);
      return { ledger, writes };
    });
    await waitFor(() => expect(result.current.ledger.loaded).toBe(true));
    const entry = result.current.ledger.page?.interventions[0];
    if (!entry) throw new Error("no chain read");

    postLabel.mockResolvedValueOnce({
      id: "33333333-0000-4000-8000-000000000001",
      label_source: "operator_page",
    });
    const reread = deferred<unknown>();
    const refresh = deferred<unknown>();
    listInterventions
      .mockReturnValueOnce(reread.promise)
      .mockReturnValueOnce(refresh.promise);
    let written: Promise<void> = Promise.resolve();
    act(() => {
      written = result.current.writes.write(
        "ledger",
        entry,
        classLabelBody(entry, "A")
      );
    });
    // The POST landed and the write's re-read is in flight.
    await waitFor(() => expect(listInterventions).toHaveBeenCalledTimes(2));
    expect(result.current.writes.busy).toBe(true);

    // Refresh, pressed during the re-read, supersedes it.
    act(() => {
      void result.current.ledger.reload();
    });
    await act(async () => {
      reread.resolve(page("11111111"));
    });
    expect(result.current.writes.busy).toBe(true);
    expect(shown({ current: result.current.ledger })).toBe("00000000");

    await act(async () => {
      refresh.resolve(page("22222222"));
      await written;
    });
    expect(result.current.writes.busy).toBe(false);
    expect(shown({ current: result.current.ledger })).toBe("22222222");
  });
});
