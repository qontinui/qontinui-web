"use client";

import { useId, useState } from "react";
import { X } from "lucide-react";
import { NAVIGATION_ONLY_PROPS } from "@/components/console";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { DocumentView } from "../../_rules/_hooks/useOverlordDocument";
import { matches } from "../../_rules/_lib/entrySearch";
import { RULES_DOCUMENT } from "../../_rules/_lib/ruleModel";
import { ruleName } from "../_lib/commentFacts";

const MOST_FOUND = 6;

const UNREAD: Record<Exclude<DocumentView["state"], "ready">, string> = {
  loading: "Reading the rules…",
  failed: "The rules could not be read.",
  absent: "This project has no rules for the overlord.",
};

/** The rules that a comment belongs to, found by their words. */
export function RulePicker({
  rules: { state, entries },
  chosen,
  disabled,
  onChange,
}: {
  rules: DocumentView;
  /** Ids of rules. */
  chosen: readonly string[];
  disabled: boolean;
  onChange: (chosen: string[]) => void;
}) {
  const id = useId();
  const [query, setQuery] = useState("");
  const words = query.trim();
  const found = entries.filter(
    (rule) =>
      words !== "" &&
      rule.state === "in_force" &&
      !chosen.includes(rule.id) &&
      matches(RULES_DOCUMENT, rule, words, new Date())
  );
  return (
    <div className="max-w-prose space-y-1">
      <Label htmlFor={id}>Rules it belongs to</Label>
      <ul className="space-y-1 py-0.5 empty:hidden">
        {chosen.map((rule) => (
          <li key={rule} className="flex items-start gap-1">
            <Button
              {...NAVIGATION_ONLY_PROPS}
              type="button"
              variant="ghost"
              className="size-5 shrink-0 p-0"
              disabled={disabled}
              aria-label={`Remove “${ruleName(rule, entries)}”`}
              onClick={() => onChange(chosen.filter((other) => other !== rule))}
            >
              <X className="size-3.5" aria-hidden />
            </Button>
            <span className="min-w-0 break-words">
              {ruleName(rule, entries)}
            </span>
          </li>
        ))}
      </ul>
      {state === "ready" ? (
        <Input
          {...NAVIGATION_ONLY_PROPS}
          id={id}
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search by words of the rule"
          disabled={disabled}
          className="h-8 text-sm"
          data-testid="overlord-training-rule-search"
        />
      ) : (
        <p role="status" className="text-xs text-muted-foreground">
          {UNREAD[state]}
        </p>
      )}
      <ul aria-label="Rules found" className="empty:hidden">
        {found.slice(0, MOST_FOUND).map((rule) => (
          <li key={rule.id}>
            <Button
              {...NAVIGATION_ONLY_PROPS}
              type="button"
              variant="ghost"
              className="h-auto min-h-8 w-full justify-start px-2 py-1 text-left font-normal whitespace-normal"
              disabled={disabled}
              onClick={() => {
                onChange([...chosen, rule.id]);
                setQuery("");
              }}
            >
              {rule.title}
            </Button>
          </li>
        ))}
      </ul>
      {words !== "" && (
        <p role="status" className="text-xs text-muted-foreground">
          {found.length === 0
            ? "No rule fits these words."
            : found.length > MOST_FOUND
              ? "More rules fit. Write another word."
              : "Press a rule to choose it."}
        </p>
      )}
    </div>
  );
}
