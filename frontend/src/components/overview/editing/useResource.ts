"use client";

/**
 * Read a resource's records and write them back through the contract.
 *
 * - **Optimistic apply.** A save shows its result immediately; the server's
 *   answer then replaces it.
 * - **Rollback.** A failed save puts the record back as it was and reports a
 *   sentence the reader can act on.
 * - **Conflict.** A save built on a version somebody else has moved past puts
 *   THEIR copy in the list and hands it back, so the caller can show both
 *   sides (`ConflictDialog`) instead of silently overwriting either.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { useOverviewPin, usePinnedState } from "../view-context";
import {
  ResourceError,
  VersionConflictError,
  createResource,
  describeWriteFailure,
  getResource,
  isRefusal,
  listResource,
  updateResource,
  type VersionedRecord,
  type WriteSource,
} from "./api";
import { useSharedRead } from "./sharedReads";

export type ListState<T> =
  | { state: "loading" }
  | { state: "error"; message: string }
  | {
      state: "ready";
      items: T[];
      degraded: string | null;
      /** Records exist that are not shared with this caller. Absent reads
       *  as false: nothing was withheld. */
      withheld?: boolean;
    };

export type SaveResult<T> =
  | { ok: true; item: T }
  | { ok: false; conflict: T }
  /** `code` is the server's machine reason when it gave one (e.g.
   *  `source_page_not_found`), so a caller can offer the fix it implies. */
  | {
      ok: false;
      error: string;
      code?: string | null;
      /** A create that got no clear answer, so the record may exist. Sent
       *  again with this key, the server answers with that record instead of
       *  making a second one. */
      lostKey?: string;
    };

export interface UpdateOptions<T> {
  /** What the record will look like once saved, shown until the server
   *  answers. Omit to show nothing until then. */
  optimistic?: (item: T) => T;
  /** Where the write comes from, for the change log. Default `ui`. */
  source?: WriteSource;
}

function newKey(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/**
 * `path` is the resource's route segment (`intent-documents`). Nothing is
 * read while `hold` is true (the active project is not yet known); `reloadKey`
 * re-reads when it changes — pass the active project id. Inside a document's
 * `SharedReadsBoundary` (`sharedReads.tsx`), the same read made by another
 * block is shared instead of made again. Every read and write goes to the
 * project the view pins (`useOverviewPin`), and a new pin starts over.
 */
export function useResourceList<T extends VersionedRecord>(
  path: string,
  {
    params,
    hold,
    reloadKey,
  }: {
    params?: Record<string, string | readonly string[]>;
    hold: boolean;
    reloadKey: unknown;
  }
) {
  const pin = useOverviewPin();
  const [list, setList] = usePinnedState<ListState<T>>(pin, {
    state: "loading",
  });
  const [nonce, setNonce] = useState(0);
  // The list as last rendered, for rolling a failed save back to what was
  // actually on screen — not to the caller's copy, which may carry a draft's
  // older version.
  const listRef = useRef(list);
  useEffect(() => {
    listRef.current = list;
  }, [list]);
  // The params object is usually a literal; compare by value, not identity.
  const paramsKey = JSON.stringify(params ?? {});
  const share = useSharedRead();

  useEffect(() => {
    if (hold) return;
    let live = true;
    setList({ state: "loading" });
    share(["list", path, paramsKey, reloadKey, nonce, pin?.tenant], () =>
      listResource<T>(
        path,
        JSON.parse(paramsKey) as Record<string, string | readonly string[]>,
        { pin }
      )
    ).then(
      (body) =>
        live &&
        setList({
          state: "ready",
          items: body.items,
          degraded: body.degraded,
          withheld: body.withheld === true,
        }),
      (err: unknown) =>
        live &&
        setList({
          state: "error",
          message: err instanceof Error ? err.message : String(err),
        })
    );
    return () => {
      live = false;
    };
  }, [path, paramsKey, hold, reloadKey, nonce, share, pin, setList]);

  const replace = useCallback(
    (item: T) => {
      setList((prev) =>
        prev.state === "ready"
          ? {
              ...prev,
              items: prev.items.map((i) => (i.id === item.id ? item : i)),
            }
          : prev
      );
    },
    [setList]
  );

  const update = useCallback(
    async (
      current: T,
      patch: Record<string, unknown>,
      options: UpdateOptions<T> = {}
    ): Promise<SaveResult<T>> => {
      const shown = listRef.current;
      const previous =
        (shown.state === "ready"
          ? shown.items.find((i) => i.id === current.id)
          : undefined) ?? current;
      if (options.optimistic) replace(options.optimistic(previous));
      try {
        const saved = await updateResource<T>(
          path,
          current.id,
          patch,
          current.version,
          { source: options.source ?? "ui", pin }
        );
        replace(saved);
        return { ok: true, item: saved };
      } catch (err) {
        if (err instanceof VersionConflictError) {
          const theirs = err.current as T;
          replace(theirs);
          return { ok: false, conflict: theirs };
        }
        replace(previous);
        return { ok: false, error: describeWriteFailure(err) };
      }
    },
    [path, replace, pin]
  );

  const create = useCallback(
    async (
      body: Record<string, unknown>,
      {
        source = "ui",
        key = newKey(),
      }: { source?: WriteSource; key?: string } = {}
    ): Promise<SaveResult<T>> => {
      try {
        // One key per record the reader meant to make; the client's own
        // retries reuse it, and so does a caller resending a lost create
        // (`lostKey`), so a lost response cannot create twice.
        const created = await createResource<T>(path, body, key, {
          source,
          pin,
        });
        setList((prev) =>
          prev.state === "ready"
            ? {
                ...prev,
                // A resent create may answer with one that is listed already.
                items: [
                  ...prev.items.filter((i) => i.id !== created.id),
                  created,
                ],
              }
            : prev
        );
        return { ok: true, item: created };
      } catch (err) {
        return {
          ok: false,
          error: describeWriteFailure(err),
          code: err instanceof ResourceError ? err.code : null,
          ...(isRefusal(err) ? {} : { lostKey: key }),
        };
      }
    },
    [path, pin, setList]
  );

  /** Take a record off the list once the server has deleted it. */
  const drop = useCallback(
    (id: string) => {
      setList((prev) =>
        prev.state === "ready"
          ? { ...prev, items: prev.items.filter((i) => i.id !== id) }
          : prev
      );
    },
    [setList]
  );

  const reload = useCallback(() => setNonce((n) => n + 1), []);

  return { list, update, create, drop, replace, reload };
}

export type RecordState<T> =
  | { state: "loading" }
  /** `status` is the HTTP status when the server answered (404: no such
   *  record here), null when it could not be asked. */
  | { state: "error"; message: string; status: number | null }
  | { state: "ready"; item: T; canEdit: boolean };

/**
 * One record of a resource, read with its served `version` and written back
 * through the contract — the single-record twin of {@link useResourceList}.
 *
 * `update` names the version the write was BUILT on (a working copy's base,
 * which may be older than the record on screen), so a peer's save in between
 * is a conflict, never an overwrite. On a conflict the hook holds THEIR copy
 * — it is now the server's truth — and hands it back for the caller to show
 * beside the writer's; the writer's working copy is the caller's and is
 * never touched here.
 */
export function useResourceRecord<T extends VersionedRecord>(
  path: string,
  id: string | null,
  { hold, reloadKey }: { hold: boolean; reloadKey: unknown }
) {
  const pin = useOverviewPin();
  const [record, setRecord] = usePinnedState<RecordState<T>>(pin, {
    state: "loading",
  });
  const [nonce, setNonce] = useState(0);
  const share = useSharedRead();

  useEffect(() => {
    if (hold || id === null) return;
    let live = true;
    setRecord({ state: "loading" });
    share(["record", path, id, reloadKey, nonce, pin?.tenant], () =>
      getResource<T>(path, id, { pin })
    ).then(
      (body) =>
        live &&
        setRecord({ state: "ready", item: body.item, canEdit: body.can_edit }),
      (err: unknown) =>
        live &&
        setRecord({
          state: "error",
          message: err instanceof Error ? err.message : String(err),
          status: err instanceof ResourceError ? err.status : null,
        })
    );
    return () => {
      live = false;
    };
  }, [path, id, hold, reloadKey, nonce, share, pin, setRecord]);

  const replace = useCallback(
    (item: T) => {
      setRecord((prev) => (prev.state === "ready" ? { ...prev, item } : prev));
    },
    [setRecord]
  );

  const update = useCallback(
    async (
      patch: Record<string, unknown>,
      baseVersion: number,
      { source = "ui" }: { source?: WriteSource } = {}
    ): Promise<SaveResult<T>> => {
      if (id === null) return { ok: false, error: "Nothing is loaded." };
      try {
        const saved = await updateResource<T>(path, id, patch, baseVersion, {
          source,
          pin,
        });
        replace(saved);
        return { ok: true, item: saved };
      } catch (err) {
        if (err instanceof VersionConflictError) {
          const theirs = err.current as T;
          replace(theirs);
          return { ok: false, conflict: theirs };
        }
        return {
          ok: false,
          error: describeWriteFailure(err),
          code: err instanceof ResourceError ? err.code : null,
        };
      }
    },
    [path, id, replace, pin]
  );

  const reload = useCallback(() => setNonce((n) => n + 1), []);

  return { record, update, replace, reload };
}
