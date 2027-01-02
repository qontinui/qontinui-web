"use client";

/**
 * What you write about the comments. It stays while you look at another one, until
 * you send it or drop it, and the browser asks before the page is left.
 */

import { useState } from "react";
import { useLeaveGuard } from "@/components/overview/editing/leave-guard";
import type { Entry } from "../../_rules/_lib/ruleModel";
import { isWritten, type FormText } from "../_lib/commentForm";

export type Work =
  | { doing: "edit"; form: FormText }
  | { doing: "delete"; from: Entry; reason: string };

/** The comment as it stood when you began; null: a new one. */
export function aboutOf(work: Work): Entry | null {
  return work.doing === "edit" ? work.form.from : work.from;
}

/** What it is about, in the middle of a sentence. */
export function nameOf(work: Work): string {
  const comment = aboutOf(work);
  return comment ? `“${comment.title}”` : "a new comment";
}

function isUnsaved(work: Work): boolean {
  return work.doing === "edit"
    ? isWritten(work.form)
    : work.reason.trim() !== "";
}

const LIST = new Intl.ListFormat("en-GB");

export interface Writing {
  workOn: (id: string) => Work | null;
  /** Goes on with what you do with a comment; null drops it. */
  work: (id: string, to: Work | null) => void;
  /** What you wrote and did not save, by the id of its comment. */
  unsaved: ReadonlyMap<string, Work>;
}

export function useWriting(): Writing {
  const [works, setWorks] = useState<ReadonlyMap<string, Work>>(new Map());
  const unsaved = new Map([...works].filter(([, work]) => isUnsaved(work)));
  const names = LIST.format([...unsaved.values()].map(nameOf));
  useLeaveGuard(
    unsaved.size > 0,
    `What you wrote for ${names} is not saved yet. Leave the page and lose it?`
  );
  return {
    workOn: (id) => works.get(id) ?? null,
    work: (id, to) =>
      setWorks((all) => {
        const next = new Map(all);
        if (to === null) next.delete(id);
        else next.set(id, to);
        return next;
      }),
    unsaved,
  };
}
