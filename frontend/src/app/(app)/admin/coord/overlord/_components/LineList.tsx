"use client";

import type { ActivityPage } from "../_hooks/useActivityPage";
import { useShowMore } from "../_hooks/useShowMore";
import { rowButtons } from "../_lib/judgeWords";
import { firstLines, type Line, type ListName } from "../_lib/lists";
import { commentOn } from "../_lib/saidWords";
import { ActivityRow } from "./ActivityRow";
import { OpenedLine } from "./OpenedLine";
import { ShowMore } from "./ShowMore";

/** The first lines of a list, the open one always among them, and "Show more". */
export function LineList({
  list,
  lines,
  page,
}: {
  list: ListName;
  lines: readonly Line[];
  page: ActivityPage;
}) {
  const { now, phone, wide, comments, open } = page;
  const upToOpen = lines.findIndex((line) => line.id === open?.id) + 1;
  const { shown, label, more } = useShowMore(
    lines.length,
    Math.max(firstLines(list, phone), upToOpen)
  );
  return (
    <>
      <ul className="space-y-1">
        {lines.slice(0, shown).map((line) => {
          const comment = commentOn(line.id, comments.entries);
          const isOpen = line.id === open?.id;
          return (
            <ActivityRow
              key={line.id}
              line={line}
              now={now}
              comment={comment}
              buttons={rowButtons(line, comment, comments.state !== "absent")}
              open={isOpen}
              onToggle={() => page.toggle(line)}
              onWrong={() => page.correct(line)}
              onSettled={() => page.settle(line)}
            >
              {isOpen && !wide && <OpenedLine line={line} page={page} />}
            </ActivityRow>
          );
        })}
      </ul>
      <ShowMore
        id={`overlord-activity-more-${list}`}
        label={label}
        onMore={more}
      />
    </>
  );
}
