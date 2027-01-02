"use client";

/**
 * The topics search. The list is on the page already, so this only settles the
 * typing before it goes into the address, where a reload and a link keep it.
 */

import { useEffect, useRef, useState } from "react";
import { Search } from "lucide-react";
import { Input } from "@/components/ui/input";
import { NAVIGATION_ONLY_PROPS } from "@/components/console";

export const SEARCH_SETTLE_MS = 200;

export function TopicSearchBox({
  applied,
  onSearch,
}: {
  applied: string;
  onSearch: (q: string) => void;
}) {
  const [typed, setTyped] = useState(applied);
  const before = useRef(applied);

  // The address changed by other means (the menu, Back): follow it, unless
  // there is typing that has not been applied yet.
  useEffect(() => {
    const previous = before.current;
    before.current = applied;
    if (applied === previous) return;
    setTyped((now) => (now.trim() === previous ? applied : now));
  }, [applied]);

  useEffect(() => {
    const next = typed.trim();
    if (next === applied) return;
    const id = setTimeout(() => onSearch(next), SEARCH_SETTLE_MS);
    return () => clearTimeout(id);
  }, [typed, applied, onSearch]);

  return (
    <div className="relative min-w-0 flex-1">
      <Search
        className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
        aria-hidden
      />
      <Input
        {...NAVIGATION_ONLY_PROPS}
        type="search"
        className="pl-8"
        placeholder="Find a topic"
        aria-label="Find a topic"
        value={typed}
        onChange={(e) => setTyped(e.target.value)}
        data-testid="coord-topics-search"
      />
    </div>
  );
}
