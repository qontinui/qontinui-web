"use client";

import { dateInWords } from "../../_rules/_lib/dates";
import { lastSaid } from "../../_rules/_lib/yourWords";
import type { TrainingPage } from "../_hooks/useTrainingPage";
import { NEW } from "../_lib/commentForm";
import { NewComment } from "./NewComment";
import { OpenedComment } from "./OpenedComment";

/** The opened comment beside the list, on a screen that has room for both. */
export function SidePanel({ page }: { page: TrainingPage }) {
  const { now, lists, opened, marks, show } = page;
  const comment = [...lists.comments, ...lists.deleted].find(
    ({ id }) => id === opened
  );
  return (
    <aside
      aria-label={opened === NEW ? "A new comment" : "The opened comment"}
      // The first comment opens by itself. It stays open once you press something in it.
      onClickCapture={() => comment && show(comment.id)}
      className="@container/overlord sticky top-4 max-h-[calc(100dvh-8rem)] overflow-y-auto"
    >
      {opened === NEW && <NewComment page={page} />}
      {comment && (
        <>
          <header className="space-y-1 rounded-t-md border border-border bg-accent/60 px-4 py-2">
            <h2 className="text-sm font-semibold break-words">
              {comment.title}
            </h2>
            <p className="text-xs text-muted-foreground">
              {[
                dateInWords(lastSaid(comment), new Date(now)),
                ...marks(comment).map(({ text }) => text),
              ].join(", ")}
            </p>
          </header>
          <OpenedComment key={comment.id} comment={comment} page={page} />
        </>
      )}
    </aside>
  );
}
