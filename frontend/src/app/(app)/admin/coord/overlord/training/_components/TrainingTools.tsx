"use client";

import { useState } from "react";
import { CoordAdminOnly } from "@/components/admin/coord/CoordAdminOnly";
import {
  FilterChips,
  NAVIGATION_ONLY_PROPS,
  RefreshButton,
} from "@/components/console";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { COMMENT_KINDS } from "../../_rules/_lib/ruleModel";
import { ActionButton } from "../../_shared/ActionButton";
import { useFocusBack } from "../../_shared/useFocusBack";
import type { TrainingPage } from "../_hooks/useTrainingPage";
import { NEW } from "../_lib/commentForm";
import { isFiltered, KIND_NAMES } from "../_lib/commentList";

/** "Add a comment", the kinds, and the search; on a phone the last two on request. */
export function TrainingTools({
  page: { comments, lists, filter, setFilter, writing, edit, refresh },
  phone,
}: {
  page: TrainingPage;
  phone: boolean;
}) {
  const [asked, setAsked] = useState(false);
  const searching = asked || isFiltered(filter);
  const { kind, query } = filter;
  const line = useFocusBack(writing.workOn(NEW) !== null, false);
  const search = comments.entries.length > 0 && (
    <>
      <FilterChips
        label="Kind"
        allLabel={
          <>
            All{" "}
            <span className="font-mono text-[11px] text-muted-foreground">
              {lists.found}
            </span>
          </>
        }
        options={lists.kinds.map((one) => ({
          value: one.kind,
          label: KIND_NAMES[one.kind],
          count: one.found,
          title: COMMENT_KINDS[one.kind],
        }))}
        selected={kind ? [kind] : []}
        onToggle={(one) =>
          setFilter({ query, kind: one === kind ? null : one })
        }
        onClear={() => setFilter({ query, kind: null })}
        testIdPrefix="overlord-training-kind"
        // Where one line cannot hold them all, the kinds have the second one.
        className="flex flex-wrap items-center gap-0.5 @max-5xl/overlord:order-last @max-5xl/overlord:basis-full [&_button]:px-2 [&_button]:text-xs"
      />
      <Input
        {...NAVIGATION_ONLY_PROPS}
        type="search"
        value={query}
        onChange={(e) => setFilter({ kind, query: e.target.value })}
        placeholder="Search your comments"
        aria-label="Search every text of your comments, the days and the ids"
        className="h-8 min-w-36 flex-1 basis-36 text-sm @2xl/overlord:max-w-sm"
        data-testid="overlord-training-search"
      />
    </>
  );
  return (
    <>
      <div
        ref={line}
        tabIndex={-1}
        className={cn(
          "flex flex-wrap items-center gap-1.5 outline-none",
          phone && "sticky top-0 z-10 -mx-3 bg-background px-3 py-1.5"
        )}
      >
        <CoordAdminOnly>
          <ActionButton
            id="overlord-training-add"
            label="Add a comment"
            does="Opens the form for a new comment."
            effect="read"
            variant="default"
            disabled={comments.textOnly}
            onPress={() => edit(null)}
          />
          {comments.textOnly && (
            <p className="max-w-prose text-xs text-muted-foreground">
              None can be added: the comments of this project are stored as one
              text.
            </p>
          )}
        </CoordAdminOnly>
        {phone && search ? (
          <Button
            {...NAVIGATION_ONLY_PROPS}
            type="button"
            size="sm"
            variant={searching ? "secondary" : "outline"}
            aria-expanded={searching}
            disabled={isFiltered(filter)}
            onClick={() => setAsked(!asked)}
            data-testid="overlord-training-find"
          >
            Search
          </Button>
        ) : (
          search
        )}
        <RefreshButton
          onRefresh={refresh}
          label="Read the comments again"
          title="Reads your comments, the rules and what the overlord did up to now."
          className="h-8"
        />
      </div>
      {phone && searching && (
        <div className="flex flex-wrap items-center gap-1.5">{search}</div>
      )}
    </>
  );
}
