"use client";

import { useState } from "react";
import { useMediaQuery } from "@/hooks/use-media-query";
import { cn } from "@/lib/utils";
import { ClosedLine } from "../../_components/ClosedLine";
import { ReadState } from "../../_rules/_components/ReadState";
import { COMMENTS_DOCUMENT } from "../../_rules/_lib/ruleModel";
import { useTrainingPage, type TrainingPage } from "../_hooks/useTrainingPage";
import { NEW } from "../_lib/commentForm";
import { CommentList } from "./CommentList";
import { RowHeadings } from "./CommentRow";
import { Intro } from "./Intro";
import { ListLine } from "./ListLine";
import { NewComment } from "./NewComment";
import { Notices } from "./Notices";
import { SidePanel } from "./SidePanel";
import { TrainingStrip } from "./TrainingStrip";
import { TrainingTools } from "./TrainingTools";

/** The comments that count no more, behind one line. */
function DeletedComments({ page }: { page: TrainingPage }) {
  const { lists, opened } = page;
  const [open, setOpen] = useState(false);
  const [last, setLast] = useState<string>();
  // A comment that opens in it opens it too. After that it stays as you leave it.
  const inside = lists.deleted.find(({ id }) => id === opened)?.id;
  if (inside !== last) {
    setLast(inside);
    setOpen(open || inside !== undefined);
  }
  if (lists.deleted.length === 0) return null;
  return (
    <ClosedLine
      data-testid="overlord-training-deleted"
      label={`Deleted (${lists.deleted.length})`}
      open={open}
      onOpenChange={setOpen}
    >
      <CommentList name="deleted" comments={lists.deleted} page={page} />
    </ClosedLine>
  );
}

/** What you said about the overlord's decisions, and what it made of it. */
export function Training() {
  const page = useTrainingPage();
  const phone = !useMediaQuery("(min-width: 768px)");
  const { beside, comments, lists, opened } = page;
  const panel = beside && opened !== null;
  return (
    <ReadState document={COMMENTS_DOCUMENT} view={comments}>
      <TrainingStrip page={page} />
      {!phone && <Intro />}
      <div
        className={cn(
          "grid items-start gap-4",
          panel ? "grid-cols-[minmax(0,5fr)_minmax(0,3fr)]" : "grid-cols-1"
        )}
      >
        {/* On a phone the tool line covers the top of what is scrolled to. */}
        <div className="@container/lines min-w-0 space-y-3 max-md:[&_[role=group]]:scroll-mt-14">
          <TrainingTools page={page} phone={phone} />
          <Notices page={page} />
          {opened === NEW && !beside && <NewComment page={page} />}
          <ListLine page={page} />
          {lists.comments.length > 0 && <RowHeadings />}
          <CommentList name="in-force" comments={lists.comments} page={page} />
          <DeletedComments page={page} />
        </div>
        {panel && <SidePanel page={page} />}
      </div>
      {phone && <Intro />}
    </ReadState>
  );
}
