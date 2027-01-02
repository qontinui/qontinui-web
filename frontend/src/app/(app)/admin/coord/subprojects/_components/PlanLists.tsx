"use client";

/** The plans of this page: in sections, as one list, or found by a search. */

import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import Link from "next/link";
import { RecordList } from "@/components/console";
import { planSearchHref } from "@/components/admin/coord/plan-progress/links";
import { NeedsYouEntry } from "@/components/admin/coord/plan-progress/NeedsYou";
import {
  findLines,
  type PlanLine,
} from "@/components/admin/coord/plan-progress/planLine";
import { PlanListLine } from "@/components/admin/coord/plan-progress/PlanListLine";
import type {
  ListContents,
  PlanListContents,
} from "@/components/admin/coord/plan-progress/planListContents";
import {
  PLAN_LIST_WORDS,
  planListHref,
  type PlanListId,
} from "@/components/admin/coord/plan-progress/planLists";
import { useShown } from "@/components/admin/coord/plan-progress/planPageParts";
import { STOPPED_SECTIONS } from "@/components/admin/coord/plan-progress/stoppedPlans";
import type { PlanRow } from "@/components/admin/coord/plan-progress/types";
import { counted } from "@/components/admin/coord/plan-progress/words";

/** How many plans a section shows before "See all". The blocked ones stand above
 *  the stopped ones, of which one must still be on the first screen. */
const SHOWN_FIRST: Partial<Record<PlanListId, number>> = {
  blocked: 2,
  one_left: 5,
};
export const shownFirst = (list: PlanListId): number => SHOWN_FIRST[list] ?? 3;
/** How many a whole list shows before "Show 20 more". */
const MOST_LINES = 50;
const MOST_ENTRIES = 20;

const LINK = "underline underline-offset-2 hover:text-foreground";
const SMALL = "text-xs text-muted-foreground";

/** Of the stopped plans the coloured line says it. */
export const OF_THE_STOPPED: ReadonlySet<PlanListId> = new Set([
  "stopped",
  ...STOPPED_SECTIONS,
]);

function Late({ list, late }: { list: PlanListId; late: boolean }) {
  if (!late || OF_THE_STOPPED.has(list)) return null;
  return (
    <p className={SMALL}>The last refresh failed. This may be out of date.</p>
  );
}

function GatesAndQuestions() {
  return (
    <>
      Look at{" "}
      <Link href="/admin/coord/gates" className={LINK}>
        Gates
      </Link>{" "}
      and{" "}
      <Link href="/admin/coord/questions" className={LINK}>
        Questions
      </Link>
      .
    </>
  );
}

function Lines({
  lines,
  loaded = true,
  skeletonRows,
  empty = null,
}: {
  lines: readonly PlanLine[];
  loaded?: boolean;
  skeletonRows?: number;
  empty?: ReactNode;
}) {
  return (
    <RecordList
      items={[...lines]}
      itemKey={(line) => line.slug}
      loaded={loaded}
      skeletonRows={skeletonRows}
      empty={empty}
      renderRow={(line, row) => <PlanListLine line={line} {...row} />}
    />
  );
}

function Entries({ rows, now }: { rows: readonly PlanRow[]; now: number }) {
  return (
    <ul className="divide-y rounded-md border">
      {rows.map((row) => (
        <NeedsYouEntry key={row.slug} row={row} now={now} />
      ))}
    </ul>
  );
}

/** What stands in the place of a list that has nothing to show. */
function Without({
  list,
  state,
}: {
  list: PlanListId;
  state: ListContents["state"];
}) {
  const ofYou = list === "needs_you";
  if (state === "read")
    return ofYou
      ? "No plan waits for you."
      : list === "stopped"
        ? "No plan has stopped."
        : "No plan is in this list now.";
  const words =
    state === "not_read"
      ? "This list could not be read. The page tries again every 30 seconds."
      : "Which plans belong here is not known yet.";
  return ofYou ? (
    <>
      {words} <GatesAndQuestions />
    </>
  ) : (
    words
  );
}

function Section({
  list,
  contents,
  onSeeAll,
  children,
}: {
  list: PlanListId;
  contents: ListContents;
  onSeeAll: () => void;
  /** The first of its plans. */
  children: (first: number) => ReactNode;
}) {
  const { state, lines, total, atLeast, says, note, late } = contents;
  const { title } = PLAN_LIST_WORDS[list];
  const first = shownFirst(list);
  // One plan alone is shown, not counted: the link would take its place.
  const all = lines.length > first + 1;
  // Where the list holds only some of them the link promises no more.
  const open =
    total !== null && lines.length < total
      ? `See these ${lines.length}`
      : `See all ${lines.length}${atLeast ? "+" : ""}`;
  return (
    <section
      className="min-w-0 space-y-2"
      aria-labelledby={`plans-${list}`}
      data-testid={`coord-plans-${list}`}
    >
      <div>
        <div className="flex items-baseline justify-between gap-3">
          <h2 id={`plans-${list}`} className="text-sm font-semibold">
            {title}
          </h2>
          {all && (
            <Link
              href={planListHref(list)}
              onClick={(e) => {
                // With a key held the list opens elsewhere, and this page stays.
                if (!(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey))
                  onSeeAll();
              }}
              className="shrink-0 text-xs text-primary underline-offset-4 hover:underline"
              aria-label={`${open}: ${title}`}
            >
              {open}
            </Link>
          )}
        </div>
        {state === "read" && lines.length > 0 && (
          <p className={SMALL}>{says}</p>
        )}
        {note && <p className={SMALL}>{note}</p>}
        <Late list={list} late={late} />
      </div>
      {state === "read" ? (
        children(all ? first : first + 1)
      ) : state === "reading" ? (
        <Lines lines={[]} loaded={false} skeletonRows={first} />
      ) : (
        <p className="text-sm text-muted-foreground">
          <Without list={list} state={state} />
        </p>
      )}
    </section>
  );
}

/** Nothing is said about a list that is known to be empty, or that coord does
 *  not serve: the coloured line says that once for all of them. */
const isThere = ({ state, lines, note }: ListContents): boolean =>
  state === "read" ? lines.length > 0 || note !== null : state !== "not_served";

export function PlansOverview({
  contents,
  now,
  onSeeAll,
}: {
  contents: PlanListContents;
  now: number;
  /** "See all" was pressed: the list takes the place of this view. */
  onSeeAll: () => void;
}) {
  const stopped = contents.of("stopped");
  const lists: PlanListId[] = [
    "blocked",
    // Its sections are known only from coord's own list.
    ...(contents.stopped === null ? (["stopped"] as const) : STOPPED_SECTIONS),
    "ends_after_wait",
  ];
  const needsYou = contents.of("needs_you");
  return (
    <div className="@container/plans">
      <div className="grid items-start gap-x-8 gap-y-6 @min-[100rem]/plans:grid-cols-2">
        {isThere(needsYou) && (
          <Section list="needs_you" contents={needsYou} onSeeAll={onSeeAll}>
            {(first) =>
              contents.needsYou.length > 0 && (
                <Entries rows={contents.needsYou.slice(0, first)} now={now} />
              )
            }
          </Section>
        )}
        {lists.map((list) => {
          const held = list === "stopped" ? stopped : contents.of(list);
          return (
            isThere(held) && (
              <Section
                key={list}
                list={list}
                contents={held}
                onSeeAll={onSeeAll}
              >
                {(first) => <Lines lines={held.lines.slice(0, first)} />}
              </Section>
            )
          );
        })}
      </div>
    </div>
  );
}

export function OnePlanList({
  list,
  contents,
  now,
  takesFocus,
}: {
  list: PlanListId;
  contents: PlanListContents;
  now: number;
  /** True once after "See all": the link that was pressed is gone, and a
   *  keyboard goes on here. */
  takesFocus: RefObject<boolean>;
}) {
  const section = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!takesFocus.current) return;
    takesFocus.current = false;
    section.current?.focus();
  }, [takesFocus]);
  const held = contents.of(list);
  const ofYou = list === "needs_you";
  const lines = useShown(held.lines, MOST_LINES, "plans");
  const entries = useShown(contents.needsYou, MOST_ENTRIES, "plans");
  const { state, says, note, late } = held;
  return (
    <section
      ref={section}
      tabIndex={-1}
      className="space-y-2 outline-none"
      aria-label={PLAN_LIST_WORDS[list].title}
      data-testid={`coord-plans-${list}`}
    >
      <div>
        {state === "read" && held.lines.length > 0 && (
          <p className={SMALL}>{says}</p>
        )}
        {note && <p className={SMALL}>{note}</p>}
        <Late list={list} late={late} />
      </div>
      {ofYou && entries.shown.length > 0 ? (
        <Entries rows={entries.shown} now={now} />
      ) : (
        <Lines
          lines={lines.shown}
          loaded={state !== "reading"}
          empty={
            state === "read" && note !== null ? null : (
              <p className="text-sm text-muted-foreground">
                <Without list={list} state={state} />
              </p>
            )
          }
        />
      )}
      {ofYou ? entries.more : lines.more}
    </section>
  );
}

/** What a search finds among the plans that this view knows. */
export function FoundPlans({
  words,
  lines,
  asking = null,
  complete,
  late,
  now,
}: {
  words: string;
  lines: readonly PlanLine[];
  /** The plans behind the lines, where each of them asks the operator. */
  asking?: readonly PlanRow[] | null;
  /** Every list that is searched was read. */
  complete: boolean;
  /** One of them is an old answer. */
  late: boolean;
  now: number;
}) {
  // An entry shows its question, and not why it stopped or what it misses.
  const found = findLines(
    asking === null
      ? lines
      : lines.map((line) => ({ ...line, reason: "", missing: [] })),
    words
  );
  const { shown, more } = useShown(found, MOST_LINES, "plans");
  const names = new Set(shown.map((line) => line.slug));
  return (
    <section className="space-y-2" data-testid="coord-plans-found">
      <p className="text-sm" role="status">
        {found.length > 0
          ? `${counted(found.length, "plan")} found${complete ? "" : " so far"}.`
          : complete
            ? "No plan on this page has these words."
            : "No plan that was read so far has these words."}{" "}
        <Link href={planSearchHref(words)} className={`${SMALL} ${LINK}`}>
          Search all plans for “{words}”
        </Link>
      </p>
      {late && (
        <p className={SMALL}>
          The last refresh failed. This may be out of date.
        </p>
      )}
      {found.length > 0 &&
        (asking === null ? (
          <Lines lines={shown} />
        ) : (
          <Entries rows={asking.filter((r) => names.has(r.slug))} now={now} />
        ))}
      {more}
    </section>
  );
}
