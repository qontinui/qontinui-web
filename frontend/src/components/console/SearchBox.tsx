"use client";

/**
 * The search box of a console list. It applies once typing settles, follows a
 * search that changes from outside (a link, Back, the menu), and never
 * overwrites an edit that was not applied yet. Clearing applies at once.
 *
 * `onSearch` must be stable: a new function starts the wait again.
 */

import { useEffect, useRef, useState } from "react";
import { Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { NAVIGATION_ONLY_PROPS } from "./navigationOnly";

export const SEARCH_SETTLE_MS = 300;

export interface SearchBoxProps {
  /** The search in force. */
  applied: string;
  /** Called with the trimmed text once typing settles. */
  onSearch: (q: string) => void;
  /** What can be typed: "Search title, text or name". */
  placeholder: string;
  /** The name for a screen reader: "Search plans". */
  label: string;
  className?: string;
  "data-testid"?: string;
}

export function SearchBox({
  applied,
  onSearch,
  placeholder,
  label,
  className,
  "data-testid": testId,
}: SearchBoxProps) {
  const [typed, setTyped] = useState(applied);
  const last = useRef(applied);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const before = last.current;
    last.current = applied;
    if (applied === before) return;
    setTyped((now) => (now.trim() === before ? applied : now));
  }, [applied]);

  useEffect(() => {
    const next = typed.trim();
    if (next === applied) return;
    const id = setTimeout(() => onSearch(next), SEARCH_SETTLE_MS);
    return () => clearTimeout(id);
  }, [typed, applied, onSearch]);

  return (
    <div className={cn("relative min-w-0 flex-1", className)}>
      <Search
        className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
        aria-hidden
      />
      <Input
        {...NAVIGATION_ONLY_PROPS}
        ref={input}
        className="pl-8 pr-8"
        placeholder={placeholder}
        aria-label={label}
        value={typed}
        onChange={(e) => setTyped(e.target.value)}
        data-testid={testId}
      />
      {typed !== "" && (
        <Button
          {...NAVIGATION_ONLY_PROPS}
          type="button"
          variant="ghost"
          size="sm"
          className="absolute right-0.5 top-1/2 h-7 -translate-y-1/2 px-2"
          onClick={() => {
            setTyped("");
            onSearch("");
            // This button goes away: the focus goes to the box.
            input.current?.focus();
          }}
          aria-label="Clear search"
          data-testid={testId && `${testId}-clear`}
        >
          <X className="size-3.5" aria-hidden />
        </Button>
      )}
    </div>
  );
}
