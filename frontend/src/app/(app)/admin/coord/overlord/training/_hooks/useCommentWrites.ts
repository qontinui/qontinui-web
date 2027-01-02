"use client";

import { useState } from "react";
import type {
  DocumentView,
  WriteResult,
} from "../../_rules/_hooks/useOverlordDocument";
import { dateOf } from "../../_rules/_lib/dates";
import { NOT_SAID, RESTORED } from "../../_rules/_lib/entryUpdates";
import type { Entry } from "../../_rules/_lib/ruleModel";
import { asksAgain } from "../_lib/commentFacts";
import {
  clauseFrom,
  NEW,
  newWords,
  titleOf,
  type FormText,
} from "../_lib/commentForm";

/** What came of a change. */
export interface Outcome {
  /** The comment, or `NEW` as long as it is not stored. */
  id: string;
  /** Its title, where it does not show itself. */
  title: string;
  result: WriteResult;
}

export interface CommentWrites {
  /** Of the last change; null: there was none, or you went on to something else. */
  outcome: Outcome | null;
  forget: () => void;
  /** How the comments that you changed read before. */
  before: ReadonlyMap<string, Entry>;
  forgetBefore: () => void;
  save: (form: FormText) => Promise<WriteResult>;
  /** "Yes, judge like this." */
  confirm: (comment: Entry) => Promise<WriteResult>;
  /** "No, forget it." Restored, the comment asks you again. */
  reject: (comment: Entry) => Promise<WriteResult>;
  remove: (comment: Entry, reason: string) => Promise<WriteResult>;
  restore: (comment: Entry) => Promise<WriteResult>;
}

const NOTHING_CHANGED: ReadonlyMap<string, Entry> = new Map();
const ASKS_AGAIN = "Restored. No run follows it until you say yes.";

/** Every change of a comment on this page. */
export function useCommentWrites({
  entries,
  writes,
}: DocumentView): CommentWrites {
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [before, setBefore] = useState(NOTHING_CHANGED);
  const today = () => dateOf(new Date());

  const report = async (
    comment: Entry | null,
    title: string,
    write: Promise<WriteResult>
  ) => {
    if (comment) {
      const { id } = comment;
      setBefore((all) => (all.has(id) ? all : new Map(all).set(id, comment)));
    }
    const result = await write;
    const stored = result.ok ? result.entry?.id : undefined;
    setOutcome({ id: stored ?? comment?.id ?? NEW, title, result });
    return result;
  };

  return {
    outcome,
    forget: () => setOutcome(null),
    before,
    forgetBefore: () => setBefore(NOTHING_CHANGED),
    save: (form) => {
      const { from, draft } = form;
      const isThere = entries.some(({ id }) => id === from?.id);
      return report(
        from,
        titleOf(form),
        from && isThere
          ? writes.change(
              from,
              draft,
              "edited on the Training page",
              newWords(form, today())
            )
          : writes.create(clauseFrom(form, new Date()))
      );
    },
    confirm: (comment) =>
      report(
        comment,
        comment.title,
        writes.setState(
          comment,
          "active",
          "said yes to it on the Training page",
          // Without words of yours it would only show an example.
          comment.words.length === 0
            ? { date: today(), text: comment.title }
            : undefined
        )
      ),
    reject: (comment) =>
      report(
        comment,
        comment.title,
        writes.setState(comment, "retired", NOT_SAID)
      ),
    remove: (comment, reason) =>
      report(
        comment,
        comment.title,
        writes.setState(comment, "retired", reason)
      ),
    restore: (comment) =>
      report(
        comment,
        comment.title,
        asksAgain(comment)
          ? writes
              .setState(comment, "proposed", RESTORED)
              .then((result) =>
                result.ok ? { ...result, message: ASKS_AGAIN } : result
              )
          : writes.setState(comment, "active", RESTORED)
      ),
  };
}
