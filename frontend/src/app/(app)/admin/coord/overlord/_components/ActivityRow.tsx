"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { useActiveTenantCoordAdmin } from "@/components/admin/coord/CoordAdminOnly";
import { NAVIGATION_ONLY_PROPS, rowAccentProps } from "@/components/console";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { Entry } from "../_rules/_lib/ruleModel";
import { whoActs } from "../_lib/activityLines";
import { judgeWords, type RowButton } from "../_lib/judgeWords";
import {
  firstQuestion,
  lineSentence,
  outcomeWords,
  sessionName,
} from "../_lib/lineWords";
import { forYou, isUnasked, lineElement, type Line } from "../_lib/lists";
import { verdictWords } from "../_lib/saidWords";
import { clock, shortTime } from "../_lib/words";
import { ActionButton } from "../_shared/ActionButton";
import { questionHref } from "../_shared/links";
import { OpensMark } from "../_shared/OpensMark";

const SMALL = "h-6 px-2 text-xs";
const COLUMNS =
  "@4xl/lines:grid @4xl/lines:grid-cols-[13rem_minmax(0,1fr)_9rem_4.5rem] @5xl/lines:grid-cols-[16rem_minmax(0,1fr)_12rem_4.5rem]";

/** The room that the buttons take beside the last line of a row on a phone. */
function roomFor(buttons: readonly RowButton[]): string | false {
  if (buttons.includes("answer")) return "pr-42";
  if (buttons.includes("settled")) return "pr-34";
  return buttons.length > 0 && "pr-18";
}

/**
 * One session: what was asked, written or decided, what came of it, and when. A
 * table line where there is room, else a few lines one below the other with the
 * buttons at the end of the last one. A member of the project has no buttons.
 */
export function ActivityRow({
  line,
  now,
  comment,
  buttons,
  open,
  onToggle,
  onWrong,
  onSettled,
  children,
}: {
  line: Line;
  now: number;
  /** Your comment on this decision. */
  comment: Entry | null;
  /** What an administrator can press here. */
  buttons: readonly RowButton[];
  open: boolean;
  onToggle: () => void;
  onWrong: () => void;
  onSettled: () => Promise<void>;
  /** The opened line, where it stands in the list. */
  children?: ReactNode;
}) {
  const mayChange = useActiveTenantCoordAdmin() === true;
  const name = sessionName(line.session);
  const sentence = lineSentence(line);
  const question = firstQuestion(line);
  const said = verdictWords(line, comment);
  const words = judgeWords(line);
  return (
    <li id={lineElement(line.id)} className="scroll-mt-4">
      <div
        {...rowAccentProps(
          { attention: whoActs(line, comment) },
          cn(
            "relative rounded-md border border-border bg-card/30 transition-colors hover:bg-accent/60 @4xl/lines:flex @4xl/lines:items-center",
            open && "bg-accent/60",
            children && "rounded-b-none"
          )
        )}
      >
        <button
          {...NAVIGATION_ONLY_PROPS}
          type="button"
          aria-expanded={open}
          onClick={onToggle}
          className={cn(
            "block min-h-9.5 w-full min-w-0 cursor-pointer rounded-md px-3 py-[3px] text-left text-[13px] leading-4 outline-none focus-visible:ring-2 focus-visible:ring-ring @4xl/lines:flex-1 @4xl/lines:items-center @4xl/lines:gap-3",
            COLUMNS
          )}
          data-testid={`overlord-activity-row-${line.id}`}
        >
          <span className="flex min-w-0 items-start gap-1.5 font-medium">
            <OpensMark open={open} />
            <span
              className={cn(
                "min-w-0 break-words",
                !open && "line-clamp-1 @4xl/lines:line-clamp-2"
              )}
              title={name}
            >
              {name}
            </span>
          </span>
          <span className="block min-w-0">
            <span className="line-clamp-2 break-words" title={sentence}>
              {sentence}
            </span>
            {said ? (
              <span className="block text-xs break-words text-muted-foreground">
                {said}
              </span>
            ) : (
              question?.recommendation && (
                <span className="hidden text-xs text-muted-foreground @4xl/lines:line-clamp-1">
                  Recommended: {question.recommendation}
                </span>
              )
            )}
          </span>
          <span
            className={cn(
              "flex min-h-6 items-center gap-2 text-xs text-muted-foreground @4xl/lines:contents",
              mayChange && roomFor(buttons)
            )}
          >
            <span className="min-w-0 break-words empty:hidden @4xl/lines:empty:block">
              {outcomeWords(line, now)}
            </span>
            {(!forYou(line) || isUnasked(line)) && (
              <span
                className="shrink-0 tabular-nums @4xl/lines:text-right"
                title={clock(line.at, now)}
              >
                {shortTime(line.at, now)}
              </span>
            )}
          </span>
        </button>
        {mayChange && (
          <div className="absolute right-0 bottom-0 flex items-center gap-1 px-2 pb-1 empty:hidden @4xl/lines:static @4xl/lines:w-42 @4xl/lines:shrink-0 @4xl/lines:justify-end @4xl/lines:py-[3px] @4xl/lines:pl-0 @4xl/lines:empty:block">
            {question && buttons.includes("answer") && (
              <Link
                href={questionHref(question.id)}
                className={cn(buttonVariants({ size: "sm" }), SMALL)}
              >
                Answer
              </Link>
            )}
            {buttons.includes("settled") && (
              <ActionButton
                id={`overlord-activity-settled-${line.id}`}
                label={words.right}
                sending="Sending…"
                does={words.hint}
                effect="write"
                className={SMALL}
                onPress={onSettled}
              />
            )}
            {buttons.includes("wrong") && (
              <ActionButton
                id={`overlord-activity-wrong-${line.id}`}
                label={words.wrongInRow}
                does="Opens the form in which you say what was wrong."
                effect="read"
                className={SMALL}
                onPress={onWrong}
              />
            )}
          </div>
        )}
      </div>
      {children}
    </li>
  );
}
