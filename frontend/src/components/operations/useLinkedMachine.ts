"use client";

import { useEffect, useRef, useState } from "react";
import { machineNamedIn } from "./machineMemoryLink";

/** How long the rows stay marked once they have been brought into view. */
export const MARKED_MS = 2_000;

function isNamed(name: string | null, hostname: string | undefined): boolean {
  return name !== null && hostname?.toLowerCase() === name.toLowerCase();
}

/**
 * Follows a link to one machine's rows (`machineMemoryLink`): brings them into
 * view and marks them for a moment.
 *
 * The browser's own jump runs before the rows are read. This one runs once,
 * when they have been, and is given up when that machine has none.
 */
export function useLinkedMachine({
  enabled,
  allRead,
}: {
  /** The link waits while this is false. */
  enabled: boolean;
  /** Whether everything that makes rows has been read. */
  allRead: boolean;
}) {
  const [linked, setLinked] = useState<string | null>(null);
  const [marked, setMarked] = useState<string | null>(null);
  const row = useRef<HTMLTableRowElement>(null);
  const pending = enabled && linked !== null;

  useEffect(() => {
    setLinked(machineNamedIn(window.location.hash));
  }, []);

  useEffect(() => {
    if (!pending || !allRead) return;
    if (row.current !== null) {
      row.current.scrollIntoView({ block: "center" });
      setMarked(linked);
    }
    setLinked(null);
  }, [pending, allRead, linked]);

  useEffect(() => {
    if (marked === null) return;
    const timer = setTimeout(() => setMarked(null), MARKED_MS);
    return () => clearTimeout(timer);
  }, [marked]);

  return {
    /**
     * While true the rows have to be on the page, whatever is folded away.
     * Not before they have been read: a read that never ends would hold it.
     */
    pending: pending && allRead,
    /** For the first of a machine's rows. */
    rowRef: (hostname: string | undefined) =>
      isNamed(linked, hostname) ? row : undefined,
    /** Whether a machine's rows are marked now. */
    isMarked: (hostname: string | undefined) => isNamed(marked, hostname),
  };
}
