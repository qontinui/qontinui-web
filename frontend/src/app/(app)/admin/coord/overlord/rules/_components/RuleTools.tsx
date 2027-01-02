"use client";

import { CoordAdminOnly } from "@/components/admin/coord/CoordAdminOnly";
import { NAVIGATION_ONLY_PROPS, RefreshButton } from "@/components/console";
import { Input } from "@/components/ui/input";
import { ActionButton } from "../../_shared/ActionButton";
import type { RulesPage } from "../_hooks/useRulesPage";

/** The search over every field of every rule, "Add a rule", and what is not saved. */
export function RuleTools({
  page: { rules, query, search, goOn, refresh },
  waiting,
  onAdd,
}: {
  page: RulesPage;
  /** What you wrote for a rule that is out of sight, by where it is kept. */
  waiting: string | null;
  onAdd: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Input
        {...NAVIGATION_ONLY_PROPS}
        type="search"
        value={query}
        onChange={({ target }) => search(target.value)}
        placeholder="Search the rules"
        aria-label="Search every text of the rules"
        className="h-8 min-w-36 flex-1 basis-40 text-sm @2xl/overlord:max-w-sm"
        data-testid="overlord-rules-search"
      />
      <CoordAdminOnly>
        {waiting !== null && (
          <ActionButton
            id="overlord-rules-go-on"
            label="Go on with what you wrote"
            does="Opens the rule with your text in it, which is not saved yet."
            effect="read"
            onPress={() => goOn(waiting)}
          />
        )}
        <ActionButton
          id="overlord-rules-add"
          label="Add a rule"
          does="Opens the form for a new rule."
          effect="read"
          disabled={rules.textOnly}
          onPress={onAdd}
        />
      </CoordAdminOnly>
      <RefreshButton
        onRefresh={refresh}
        label="Read the rules again"
        title="Reads the rules, your comments and what the runs did with them. The page also does this every few minutes."
        className="h-8"
      />
      {rules.textOnly && (
        <CoordAdminOnly>
          <p className="basis-full text-xs text-muted-foreground">
            None can be added: the rules of this project are stored as one text.
          </p>
        </CoordAdminOnly>
      )}
    </div>
  );
}
