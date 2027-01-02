"use client";

/** Everything the Training page reads and remembers, for the parts that show it. */

import { useCallback, useRef, useState } from "react";
import { useVisiblePoll } from "@/components/admin/coord/useVisiblePoll";
import { useMediaQuery } from "@/hooks/use-media-query";
import { useJump } from "../../_hooks/useJump";
import { useNow } from "../../_hooks/useNow";
import {
  useOverlordDocument,
  type DocumentView,
} from "../../_rules/_hooks/useOverlordDocument";
import {
  COMMENTS_DOCUMENT,
  RULES_DOCUMENT,
  type Entry,
} from "../../_rules/_lib/ruleModel";
import { useThirtyDays, type ActivityView } from "../../_shared/useActivity";
import { formOf, NEW, type FormText } from "../_lib/commentForm";
import {
  ALL_COMMENTS,
  listed,
  type Listed,
  type ListFilter,
} from "../_lib/commentList";
import { marksOf, type Mark } from "../_lib/commentMarks";
import { commentElement } from "../_lib/place";
import { useCommentAddress } from "./useCommentAddress";
import { useCommentWrites, type CommentWrites } from "./useCommentWrites";
import { useKnownOfRuns, type KnownOfRuns } from "./useKnownOfRuns";
import { aboutOf, useWriting, type Writing } from "./useWriting";

const FIVE_MINUTES = 5 * 60_000;

export interface TrainingPage {
  now: number;
  /** There is room for the opened comment beside the list. */
  beside: boolean;
  comments: DocumentView;
  rules: DocumentView;
  /** What the overlord did in the last 30 days. */
  use: ActivityView;
  runs: KnownOfRuns;
  writes: CommentWrites;
  writing: Writing;
  filter: ListFilter;
  setFilter: (filter: ListFilter) => void;
  lists: Listed;
  /** All that is special about a comment, the most important first. */
  marks: (comment: Entry) => Mark[];
  /** The id of the comment that is open, `NEW` while you write one, or null. */
  opened: string | null;
  show: (id: string) => void;
  toggle: (id: string) => void;
  /** Opens the form of a comment; null: of a new one. A half-written text is kept. */
  edit: (comment: Entry | null) => void;
  /** Goes back to what you wrote for a comment. */
  goOn: (id: string) => void;
  /** Closes the form or the question of a comment, and drops what is written in it. */
  drop: (id: string) => void;
  /** Stores what is written in a form. */
  send: (form: FormText) => Promise<void>;
  /** The address names a comment that this project does not have. */
  missing: boolean;
  refresh: () => Promise<void>;
}

export function useTrainingPage(): TrainingPage {
  const now = useNow();
  const beside = useMediaQuery("(min-width: 1800px)", false);
  const jumpTo = useJump();
  const comments = useOverlordDocument(COMMENTS_DOCUMENT);
  const rules = useOverlordDocument(RULES_DOCUMENT);
  const use = useThirtyDays();
  const runs = useKnownOfRuns(comments, rules, use.activity);
  const writes = useCommentWrites(comments);
  const writing = useWriting();

  const [filter, setFilter] = useState(ALL_COMMENTS);
  const sortAnew = (to: ListFilter) => {
    writes.forgetBefore();
    setFilter(to);
  };
  // One that somebody removed for good stays as long as what you wrote for it.
  const removed = [...writing.unsaved.values()].flatMap((work) => {
    const comment = aboutOf(work);
    const isStored = comments.entries.some(({ id }) => id === comment?.id);
    return comment === null || isStored ? [] : [comment];
  });
  const entries = [...comments.entries, ...removed];
  const lists = listed(entries, filter, writes.before, writing.unsaved, now);
  const shown = [...lists.comments, ...lists.deleted];

  const ready = comments.state === "ready";
  const { named, show } = useCommentAddress(ready, (arrivedAt) => {
    if (!arrivedAt) {
      show(entries.find((c) => c.state === "suggested")?.id ?? null);
      return;
    }
    if (!shown.some(({ id }) => id === arrivedAt)) sortAnew(ALL_COMMENTS);
    jumpTo(commentElement(arrivedAt));
  });
  const stands =
    named === NEW
      ? writing.workOn(NEW) !== null
      : shown.some(({ id }) => id === named);
  const opened = (stands ? named : beside ? shown[0]?.id : null) ?? null;
  const present = useRef({ opened, atWork: false });
  present.current = {
    opened,
    atWork: opened !== null && writing.workOn(opened) !== null,
  };

  const rereadComments = comments.refresh;
  const rereadRules = rules.refresh;
  const askRuns = runs.error === null ? undefined : runs.again;
  const reread = useCallback(
    () => Promise.all([rereadComments(), rereadRules(), askRuns?.()]),
    [rereadComments, rereadRules, askRuns]
  );
  // Nothing moves while you write.
  useVisiblePoll(
    useCallback(
      () => (present.current.atWork ? undefined : reread()),
      [reread]
    ),
    FIVE_MINUTES
  );

  const goOn = (id: string) => {
    writes.forget();
    show(id);
    if (!beside) jumpTo(commentElement(id));
  };
  return {
    now,
    beside,
    comments,
    rules,
    use,
    runs,
    writes,
    writing,
    filter,
    setFilter: sortAnew,
    lists,
    marks: (comment) =>
      marksOf(
        comment,
        { ...runs, unsaved: writing.unsaved, activity: use.activity },
        now
      ),
    opened,
    show,
    toggle: (id) => {
      writes.forget();
      show(id === opened && !beside ? null : id);
    },
    edit: (comment) => {
      const id = comment?.id ?? NEW;
      if (writing.workOn(id) === null) {
        writing.work(id, { doing: "edit", form: formOf(comment) });
      }
      if (comment === null) goOn(NEW);
      else writes.forget();
    },
    goOn,
    drop: (id) => {
      writes.forget();
      writing.work(id, null);
    },
    send: async (form) => {
      const id = form.from?.id ?? NEW;
      const result = await writes.save(form);
      if (!result.ok) return;
      writing.work(id, null);
      const stored = result.entry?.id ?? form.from?.id ?? null;
      // You went on to another comment meanwhile: then the page only says it.
      if (stored === id || present.current.opened !== id) return;
      sortAnew(ALL_COMMENTS);
      show(stored);
      if (stored !== null && !beside) jumpTo(commentElement(stored));
    },
    missing: ready && Boolean(named) && !entries.some(({ id }) => id === named),
    refresh: async () => {
      writes.forgetBefore();
      await Promise.all([reread(), use.refresh()]);
    },
  };
}
