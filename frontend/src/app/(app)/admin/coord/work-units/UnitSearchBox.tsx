"use client";

/** The search box of the work-unit list; it applies once typing settles. */

import { useEffect, useRef, useState } from "react";
import { Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

const SETTLE_MS = 300;

export function UnitSearchBox({
  applied,
  onSearch,
  className = "",
}: {
  applied: string;
  onSearch: (q: string) => void;
  className?: string;
}) {
  const [typed, setTyped] = useState(applied);
  const last = useRef(applied);

  // The address changed from outside: follow it, unless something is typed.
  useEffect(() => {
    const before = last.current;
    last.current = applied;
    if (applied !== before) {
      setTyped((now) => (now.trim() === before ? applied : now));
    }
  }, [applied]);

  useEffect(() => {
    const next = typed.trim();
    if (next === applied) return;
    const id = setTimeout(() => onSearch(next), SETTLE_MS);
    return () => clearTimeout(id);
  }, [typed, applied, onSearch]);

  return (
    <div className={`relative min-w-0 flex-1 ${className}`}>
      <Search
        className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
        aria-hidden
      />
      <Input
        className="pl-8 pr-8"
        placeholder="Search all by title or name"
        aria-label="Search work units"
        value={typed}
        onChange={(e) => setTyped(e.target.value)}
        data-testid="coord-work-units-search"
      />
      {typed !== "" && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="absolute right-0.5 top-1/2 h-7 -translate-y-1/2 px-2"
          onClick={() => {
            setTyped("");
            onSearch("");
          }}
          aria-label="Clear search"
        >
          <X className="size-3.5" aria-hidden />
        </Button>
      )}
    </div>
  );
}
