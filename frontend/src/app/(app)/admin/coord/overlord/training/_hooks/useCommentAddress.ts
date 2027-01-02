"use client";

import { useEffect, useRef } from "react";
import { useSearchParams } from "next/navigation";
import { withComment } from "../_lib/place";

/** The comment that the address names, and the way to name another one. */
export function useCommentAddress(
  /** The comments are read. */
  ready: boolean,
  /** You came with this address, or it has changed since; not by `show`. */
  onArrival: (named: string | null) => void
): { named: string | null; show: (comment: string | null) => void } {
  const named = useSearchParams()?.get("comment") ?? null;
  const own = useRef<string | null>(undefined);
  const arrive = useRef<() => void>(undefined);
  arrive.current = () => {
    if (named === own.current) return;
    own.current = named;
    onArrival(named);
  };
  useEffect(() => {
    if (ready) arrive.current?.();
  }, [ready, named]);

  const show = (comment: string | null) => {
    own.current = comment;
    const { pathname, search } = window.location;
    const query = withComment(search, comment);
    if (query !== search) {
      window.history.replaceState(null, "", pathname + query);
    }
  };
  return { named, show };
}
