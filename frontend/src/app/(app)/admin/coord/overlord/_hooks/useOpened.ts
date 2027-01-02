"use client";

import { useState } from "react";
import { useLeaveGuard } from "@/components/overview/editing/leave-guard";
import type { FormText } from "../_lib/answerForm";
import { withDecision } from "../_lib/arrival";
import type { Line } from "../_lib/lists";

const UNSENT =
  "What you wrote about a session is not sent yet. Leave the page and lose it?";

/** A form that is open. */
interface Writing {
  line: Line;
  form: FormText;
  /** What it held before you wrote in it. */
  before: string;
}

export interface OpenedView {
  /** The line that you chose to open, as it stood then. */
  chosen: Line | null;
  /**
   * Lines that stay as they stood, whatever is read meanwhile: you wrote about them,
   * or you have answered the one that is open and not left it yet.
   */
  held: Line[];
  /** What is written in the form of a line; null: its form is closed. */
  formOf: (line: Line) => FormText | null;
  /** Opens the line to which the address led you. */
  arrive: (line: Line) => void;
  /** Opens the line, or none. The address follows, so that a reload opens it again. */
  choose: (line: Line | null) => void;
  /** Opens the line with this in its form; null closes the form and opens nothing. */
  write: (line: Line, form: FormText | null) => void;
}

/**
 * Which line you opened, and what you wrote: the text stays while its line is
 * closed, and the browser asks before the page is left.
 */
export function useOpened(
  /** You have sent an answer to this line. */
  isAnswered: (line: Line) => boolean
): OpenedView {
  const [chosen, setChosen] = useState<Line | null>(null);
  const [forms, setForms] = useState<Record<string, Writing>>({});

  const choose = (line: Line | null) => {
    setChosen(line);
    const { pathname, search } = window.location;
    const query = withDecision(search, line);
    // Writing chooses the line with every key, and browsers limit these calls.
    if (query !== search) {
      window.history.replaceState(null, "", pathname + query);
    }
  };

  const isUnsent = ({ form, before }: Writing) => form.comment !== before;
  const open = Object.values(forms);
  useLeaveGuard(open.some(isUnsent), UNSENT);

  const written = open
    .filter((one) => one.line.id === chosen?.id || isUnsent(one))
    .map(({ line }) => line);
  const answered =
    chosen !== null && isAnswered(chosen) && !forms[chosen.id] ? [chosen] : [];
  return {
    chosen,
    held: [...written, ...answered],
    formOf: ({ id }) => forms[id]?.form ?? null,
    arrive: setChosen,
    choose,
    write: (line, form) => {
      if (form !== null) choose(line);
      setForms(({ [line.id]: now, ...others }) => {
        if (form === null) return others;
        const before = now?.before ?? form.comment;
        return { ...others, [line.id]: { line, form, before } };
      });
    },
  };
}
