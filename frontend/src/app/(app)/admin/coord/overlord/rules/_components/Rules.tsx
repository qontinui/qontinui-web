"use client";

import { useMediaQuery } from "@/hooks/use-media-query";
import { cn } from "@/lib/utils";
import { ReadState } from "../../_rules/_components/ReadState";
import { matches } from "../../_rules/_lib/entrySearch";
import { RULES_DOCUMENT } from "../../_rules/_lib/ruleModel";
import { ADDING } from "../_hooks/useRuleDesk";
import { useRulesPage } from "../_hooks/useRulesPage";
import {
  arrivalList,
  entriesIn,
  listNames,
  listOf,
  listsOf,
} from "../_lib/lists";
import { NEW } from "../_lib/place";
import { AddRule } from "./AddRule";
import type { RowTools } from "./EntryList";
import { GoneRule } from "./GoneRule";
import { HeadingList } from "./HeadingList";
import { HeadingPanels } from "./HeadingPanels";
import { LimitsLine } from "./LimitsLine";
import { ListContent } from "./ListContent";
import { RulesIntro } from "./RulesIntro";
import { RulesState } from "./RulesState";
import { RuleTools } from "./RuleTools";
import { SearchResults } from "./SearchResults";
import { SidePanel } from "./SidePanel";
import { WordsLine } from "./WordsLine";

/** The rules the overlord follows, and every way to change them. */
export function Rules() {
  const page = useRulesPage();
  const { rules, cases, changes, place, go, query, search, desk } = page;
  const { entries, layout } = rules;
  const { unsaved } = desk;
  const narrow = !useMediaQuery("(min-width: 1024px)");
  const wide = useMediaQuery("(min-width: 1800px)", false);

  const lists = listsOf(entries, layout, place);
  const opened = entries.find(({ id }) => id === place.rule) ?? null;
  const named =
    opened && !entriesIn(lists, place.heading, wide).includes(opened)
      ? listOf(opened, layout)
      : place.heading;
  const names = listNames(
    {
      changed: changes.changes.length,
      // One that you just rejected stays in its place, and waits no more.
      suggested: lists.suggested.filter((e) => e.state === "suggested").length,
      noRule: cases.length,
    },
    lists.headings,
    named
  );
  const list = names.some(({ key }) => key === named)
    ? named
    : narrow
      ? null
      : arrivalList(lists.headings, layout);

  const words = query.trim();
  const hits = entries.filter((entry) =>
    matches(RULES_DOCUMENT, entry, words, new Date(page.now))
  );
  // What you have not saved yet stays in sight while you search.
  const found = words
    ? listsOf(
        entries.filter((e) => hits.includes(e) || unsaved.includes(e.id)),
        layout
      )
    : null;
  const adding = place.add !== null;
  const beside =
    wide && !adding
      ? (opened ??
        entriesIn(found ?? lists, found ? null : (list ?? ""), true)[0] ??
        null)
      : null;
  const panel = beside !== null || (wide && adding);
  const tools: RowTools = {
    page,
    open: (beside ?? opened)?.id ?? null,
    beside: wide,
    list: found ? null : list,
  };
  const inSight = adding ? ADDING : (beside?.id ?? place.rule);
  // The one after what is in sight, so that pressing on leads to each of them.
  const after = unsaved.findIndex((id) => id === inSight) + 1;
  const waiting =
    [...unsaved.slice(after), ...unsaved].find((id) => id !== inSight) ?? null;
  const choose = (heading: string | null) => {
    search("");
    go({ heading });
  };

  const results = found && (
    <SearchResults
      query={words}
      hits={hits.length}
      found={found}
      tools={tools}
      onClear={() => search("")}
    />
  );
  const content = list !== null && (
    <ListContent
      list={list}
      lists={lists}
      cases={cases}
      goesOn={wide}
      tools={tools}
    />
  );
  return (
    <>
      <RulesState page={page} />
      <ReadState document={RULES_DOCUMENT} view={rules}>
        <LimitsLine limits={layout.limits} />
        <WordsLine words={layout.words} />
        {!narrow && <RulesIntro />}
        <RuleTools
          page={page}
          waiting={waiting}
          onAdd={() => go({ heading: list, add: NEW })}
        />
        {place.rule !== null && !opened && (
          <GoneRule key={place.rule} id={place.rule} page={page} />
        )}
        {narrow ? (
          <div className="@container/rules space-y-4">
            {adding && <AddRule page={page} />}
            {results ?? (
              <HeadingPanels names={names} open={list} onOpen={choose}>
                {content}
              </HeadingPanels>
            )}
            <RulesIntro />
          </div>
        ) : (
          <div
            className={cn(
              "grid items-start gap-4",
              panel
                ? "grid-cols-[15rem_minmax(0,5fr)_minmax(0,4fr)]"
                : "grid-cols-[15rem_minmax(0,1fr)]"
            )}
          >
            <HeadingList
              names={names}
              open={found ? null : list}
              onOpen={choose}
            />
            <div className="@container/rules min-w-0 space-y-4">
              {adding && !wide && <AddRule page={page} />}
              {results ?? content}
            </div>
            {panel && <SidePanel entry={beside} page={page} />}
          </div>
        )}
      </ReadState>
    </>
  );
}
