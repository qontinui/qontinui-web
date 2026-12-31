"use client";

/**
 * The item an editor has open
 *
 * A project's items can be replaced at any time: a colleague saved, another
 * version was loaded, another project was opened. An editor that keeps the item
 * itself shows and saves old content then. So it keeps the id, and reads the
 * item from the store.
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { toast } from "sonner";
import {
  countOtherWrites,
  onOtherWrite,
} from "@/lib/sync/tracking-suppression";
import { useAutomationStore } from "@/stores/automation";

interface WithId {
  id: string;
}

interface GoneItemOptions<T extends WithId> {
  /** What is open; null when nothing is. */
  id: string | null;
  /** The project's item with that id; null when there is none. */
  item: T | null;
  /** What it is, with its name: `The workflow "Login"`. */
  describe: (item: T) => string;
  /** What can have become of it. */
  fate?: string;
  close: () => void;
}

/**
 * Close an editor whose item is gone, and say so, unless the user removed it
 * here. With another project open the editor is closed too, for that project
 * can hold an item of the same id.
 *
 * `item` must be missing from the first render after the store lost it: that is
 * how a removal here is told from one that came with other content.
 */
export function useGoneItem<T extends WithId>(options: GoneItemOptions<T>) {
  const { id, item } = options;
  const projectId = useAutomationStore((state) => state.projectId);
  const otherWrites = useSyncExternalStore(
    onOtherWrite,
    countOtherWrites,
    countOtherWrites
  );
  const latest = useRef({ ...options, projectId });
  useEffect(() => {
    latest.current = { ...options, projectId };
  });
  /** The open item as it was last there, whose it is, and since when. */
  const seen = useRef<{
    item: T;
    projectId: string | null;
    otherWrites: number;
  } | null>(null);

  useEffect(() => {
    if (id === null) {
      seen.current = null;
      return;
    }
    const isSame = () =>
      seen.current?.item.id !== id ||
      seen.current.projectId === null ||
      seen.current.projectId === latest.current.projectId;
    if (item && isSame()) {
      seen.current = { item, projectId, otherWrites };
      return;
    }
    if (seen.current?.item.id !== id) return;
    const removedHere = seen.current.otherWrites === otherWrites;
    // A moment later, for a project's items and its id are not replaced in one
    // step, and neither are a deletion here and the close that goes with it.
    const timer = setTimeout(() => {
      const {
        id: idNow,
        item: itemNow,
        describe,
        fate = "was removed",
        close,
      } = latest.current;
      const last = seen.current;
      if (idNow !== id || !last || (itemNow && isSame())) return;
      seen.current = null;
      if (
        !removedHere &&
        isSame() &&
        last.projectId === latest.current.projectId
      ) {
        toast.info(`${describe(last.item)} ${fate}`, {
          id: `gone-${id}`,
          description:
            "It is no longer in this project, so it was closed here.",
        });
      }
      close();
    }, 0);
    return () => clearTimeout(timer);
  }, [id, item, projectId, otherWrites]);
}

/**
 * The open item of a list, read by its id. `isOpen` stays true for a gone item
 * until its editor is closed.
 */
export function useOpenItem<T extends WithId>(
  items: readonly T[],
  describe: (item: T) => string,
  onGone?: () => void
): [item: T | null, open: (item: WithId | null) => void, isOpen: boolean] {
  const [id, setId] = useState<string | null>(null);
  const item = useMemo(
    () => (id === null ? null : (items.find((one) => one.id === id) ?? null)),
    [items, id]
  );
  useGoneItem({
    id,
    item,
    describe,
    close: () => {
      setId(null);
      onGone?.();
    },
  });
  const open = useCallback(
    (next: WithId | null) => setId(next?.id ?? null),
    []
  );
  return [item, open, id !== null];
}

/**
 * What the user typed into a form about an item, and has not applied. The other
 * fields follow the item, so applying the form changes nothing the user did not.
 * `key` is the item: with another one the form starts anew.
 */
export function useDraft<F extends object>(key: string | null, current: F) {
  const [draft, setDraft] = useState<{ key: string | null; typed: Partial<F> }>(
    {
      key,
      typed: {},
    }
  );
  const typed = draft.key === key ? draft.typed : {};
  const latest = useRef(current);
  useEffect(() => {
    latest.current = current;
  });

  const change = useCallback(
    (changes: Partial<F>) =>
      setDraft((before) => {
        const next: Partial<F> = {
          ...(before.key === key ? before.typed : {}),
          ...changes,
        };
        for (const field of Object.keys(changes) as (keyof F)[]) {
          if (Object.is(next[field], latest.current[field])) delete next[field];
        }
        return { key, typed: next };
      }),
    [key]
  );
  const discard = useCallback(() => setDraft({ key, typed: {} }), [key]);
  return { values: { ...current, ...typed } as F, change, discard };
}
