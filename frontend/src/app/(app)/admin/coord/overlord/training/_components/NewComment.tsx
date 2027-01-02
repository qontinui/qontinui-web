"use client";

import type { TrainingPage } from "../_hooks/useTrainingPage";
import { NEW } from "../_lib/commentForm";
import { commentElement } from "../_lib/place";
import { CommentForm } from "./CommentForm";

/** The form of a new comment, while you write one. */
export function NewComment({ page }: { page: TrainingPage }) {
  const work = page.writing.workOn(NEW);
  if (work?.doing !== "edit") return null;
  return (
    <div
      id={commentElement(NEW)}
      className="@container/opened scroll-mt-4 rounded-md border border-border bg-card px-4 py-3 text-sm [--input:var(--border)] max-md:scroll-mt-14"
    >
      <CommentForm form={work.form} page={page} />
    </div>
  );
}
