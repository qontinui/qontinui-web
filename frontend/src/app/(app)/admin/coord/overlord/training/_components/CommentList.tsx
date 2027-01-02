"use client";

import { useState } from "react";
import { ShowMore } from "../../_components/ShowMore";
import { useShowMore } from "../../_hooks/useShowMore";
import { foundIn } from "../../_rules/_lib/entrySearch";
import { COMMENTS_DOCUMENT, type Entry } from "../../_rules/_lib/ruleModel";
import type { TrainingPage } from "../_hooks/useTrainingPage";
import { withYourWords } from "../_lib/commentFacts";
import { CommentRow } from "./CommentRow";
import { OpenedComment } from "./OpenedComment";

const FIRST_COMMENTS = 20;

/** The first comments of a list, the open one always among them, and "Show more". */
export function CommentList({
  name,
  comments,
  page,
}: {
  name: string;
  comments: readonly Entry[];
  page: TrainingPage;
}) {
  const { now, filter, opened, beside } = page;
  const upToOpen = comments.findIndex(({ id }) => id === opened) + 1;
  // It only grows: what you press must not vanish when something else opens.
  const [first, setFirst] = useState(FIRST_COMMENTS);
  if (upToOpen > first) setFirst(upToOpen);
  const { shown, label, more } = useShowMore(comments.length, first);
  return (
    <>
      <ul className="space-y-1 empty:hidden">
        {comments.slice(0, shown).map((comment) => {
          const open = comment.id === opened;
          const [mark] = page.marks(comment);
          const { query } = filter;
          const where = foundIn(
            COMMENTS_DOCUMENT,
            withYourWords(comment),
            query,
            new Date(now)
          );
          return (
            <CommentRow
              key={comment.id}
              comment={comment}
              mark={[mark?.text, where && `found ${where}`]
                .filter(Boolean)
                .join(", ")}
              now={now}
              open={open}
              onToggle={() => page.toggle(comment.id)}
            >
              {open && !beside && (
                <OpenedComment comment={comment} page={page} />
              )}
            </CommentRow>
          );
        })}
      </ul>
      <ShowMore
        id={`overlord-training-more-${name}`}
        label={label}
        onMore={more}
      />
    </>
  );
}
