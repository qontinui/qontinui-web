import type { DeskChange } from "../film/desk";
import {
  FINISH_DAY,
  GENERAL_NOTE,
  LANGUAGES,
  NEW_FINISH_DAY,
  NEW_TOTAL_COST,
  SCREEN_NOTE,
  TOTAL_COST,
  type Phase,
} from "../film/project";

/**
 * The live project page's own small world: what can be pointed at on the example's screen, what each
 * suggested note does, and how a note moves from sent to done. Pure data and functions; the timing
 * and the drawing are `try-it.tsx`. Nothing here leaves the browser.
 */

export type PartId =
  | "slides"
  | "answer"
  | "sources"
  | "search"
  | "projects"
  | "access"
  | "make"
  | "reports";
export type Target = PartId | "project";

/** What a change to the whole project would do to its plan. */
export interface Larger {
  phase: Phase;
  days: number;
  cost: number;
}
export interface Suggestion {
  text: string;
  /** What is different on the example's screen afterwards: easy to miss, and nothing to see for some. */
  result?: string;
  change?: DeskChange;
  larger?: Larger;
  /** Where the note stops, for work the example has not reached yet. */
  stops?: "planned";
}

export const PART_IDS: readonly PartId[] = [
  "search",
  "projects",
  "reports",
  "access",
  "answer",
  "sources",
  "make",
  "slides",
];

export const TARGETS: Record<
  Target,
  { label: string; suggestions: readonly Suggestion[] }
> = {
  search: {
    label: "Search",
    suggestions: [
      {
        text: "Search inside the documents too.",
        change: "documents",
        result: "The search covers the documents too.",
      },
    ],
  },
  projects: {
    label: "Projects",
    suggestions: [
      {
        text: "Grey out the finished projects.",
        change: "finished",
        result: "Two finished projects are grey.",
      },
    ],
  },
  reports: {
    label: "Reports",
    suggestions: [
      {
        text: "Start with the monthly client report.",
        change: "report",
        stops: "planned",
        result: "The monthly report comes first.",
      },
    ],
  },
  access: {
    label: "Who can see it",
    suggestions: [
      {
        text: "Show who these people are.",
        change: "faces",
        result: "Their initials are at the top of the project.",
      },
    ],
  },
  answer: {
    label: "Answer",
    suggestions: [
      {
        text: "Keep answers to one sentence.",
        change: "short",
        result: "The answer is one sentence long.",
      },
    ],
  },
  sources: {
    label: "Sources",
    suggestions: [
      {
        text: "Show the year of each source.",
        change: "years",
        result: "Each source shows its year.",
      },
    ],
  },
  make: {
    label: "Make slides",
    suggestions: [
      {
        text: "Add a button that sums up a conversation.",
        change: "summary",
        result: "“Sum up” stands beside “Make slides”.",
      },
    ],
  },
  slides: {
    label: "Slides",
    suggestions: [
      {
        text: SCREEN_NOTE,
        change: "layout",
        result: "The slides have your dark title bar.",
      },
    ],
  },
  project: {
    label: "The whole project",
    suggestions: [
      {
        text: GENERAL_NOTE,
        larger: {
          phase: LANGUAGES,
          days: NEW_FINISH_DAY - FINISH_DAY,
          cost: NEW_TOTAL_COST - TOTAL_COST,
        },
      },
      {
        text: "Clients should be able to sign in and see their own project.",
        larger: {
          phase: { name: "Client sign-in", from: 80, to: 124, hue: 0.9 },
          days: 14,
          cost: 5_200,
        },
      },
      {
        text: "Use our own colour for buttons and links.",
        change: "colour",
        result: "Buttons and links have your colour.",
      },
    ],
  },
};

/** `yours`: a note in the visitor's own words, which the example cannot act on. */
export type Status =
  | "sent"
  | "planned"
  | "building"
  | "done"
  | "yours"
  | "proposed"
  | "agreed"
  | "declined";

export interface Note {
  id: number;
  target: Target;
  text: string;
  suggestion?: Suggestion;
  status: Status;
}

const plain = (text: string) =>
  text
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[.!]+$/, "")
    .toLowerCase();

export function newNote(id: number, target: Target, text: string): Note {
  const suggestion = TARGETS[target].suggestions.find(
    (s) => plain(s.text) === plain(text)
  );
  return { id, target, text: text.trim(), suggestion, status: "sent" };
}

/** The status after this one, and how long the example takes to reach it; null when it stays. */
export function nextStatus(
  note: Note
): { status: Status; after: number } | null {
  if (note.status === "sent") {
    if (!note.suggestion) return { status: "yours", after: 900 };
    return note.suggestion.larger
      ? { status: "proposed", after: 1000 }
      : { status: "planned", after: 800 };
  }
  if (note.status === "planned" && !note.suggestion?.stops)
    return { status: "building", after: 900 };
  if (note.status === "building") return { status: "done", after: 1300 };
  return null;
}

export type Action =
  | { type: "send"; target: Target; text: string }
  | { type: "advance"; id: number }
  | { type: "decide"; id: number; agree: boolean }
  | { type: "reset" };

export function reduce(
  notes: readonly Note[],
  action: Action
): readonly Note[] {
  switch (action.type) {
    case "send":
      return action.text.trim()
        ? [...notes, newNote(notes.length + 1, action.target, action.text)]
        : notes;
    case "advance":
      return notes.map((note) => {
        const next = note.id === action.id ? nextStatus(note) : null;
        return next ? { ...note, status: next.status } : note;
      });
    case "decide":
      return notes.map((note) =>
        note.id === action.id && note.status === "proposed"
          ? { ...note, status: action.agree ? "agreed" : "declined" }
          : note
      );
    case "reset":
      return [];
  }
}

/** What the example's screen looks like once these notes are done. */
export function changesOf(notes: readonly Note[]): ReadonlySet<DeskChange> {
  return new Set(
    notes.flatMap(({ status, suggestion }) =>
      suggestion?.change &&
      (status === "done" || (status === "planned" && suggestion.stops))
        ? [suggestion.change]
        : []
    )
  );
}

/** The larger change that waits for an answer. Two sent quickly are asked about one after the other. */
export const askedNow = (notes: readonly Note[]): Note | undefined =>
  notes.find(({ status }) => status === "proposed");

/** The plan with every larger change that has been agreed, and optionally the one being asked about. */
export function planOf(
  notes: readonly Note[],
  withAsked: boolean
): { finish: number; cost: number; phases: readonly Phase[] } {
  const asked = withAsked ? askedNow(notes) : undefined;
  const larger = notes.flatMap((note) =>
    note.suggestion?.larger && (note.status === "agreed" || note === asked)
      ? [note.suggestion.larger]
      : []
  );
  return {
    finish: larger.reduce((day, { days }) => day + days, FINISH_DAY),
    cost: larger.reduce((sum, { cost }) => sum + cost, TOTAL_COST),
    phases: larger.map(({ phase }) => phase),
  };
}

const withResult = (status: string, suggestion?: Suggestion) =>
  suggestion?.result ? `${status}. ${suggestion.result}` : status;

export function statusText({ status, suggestion }: Note): string {
  switch (status) {
    case "sent":
      return "Sent";
    case "planned":
      return suggestion?.stops
        ? withResult("Planned next", suggestion)
        : "Planned";
    case "building":
      return "Being built";
    case "done":
      return withResult("Done", suggestion);
    case "yours":
      return "This example can only carry out the suggested changes. On your own project, Qontinui would plan and build this one.";
    case "proposed":
      return "Waiting for your answer";
    case "agreed":
      return suggestion?.larger
        ? `Agreed. Days ${suggestion.larger.phase.from} to ${suggestion.larger.phase.to}`
        : "Agreed";
    case "declined":
      return "Declined. The plan stays as it was.";
  }
}

/** The suggestions for this target that have not been sent yet. The first is written into the field. */
export function suggestionsLeft(
  target: Target,
  notes: readonly Note[]
): readonly string[] {
  return left(target, notes).map(({ text }) => text);
}
/** The next change to offer that would move the finish and the cost. */
export const largerLeft = (notes: readonly Note[]): string | undefined =>
  left("project", notes).find(({ larger }) => larger)?.text;

function left(target: Target, notes: readonly Note[]): readonly Suggestion[] {
  const sent = new Set(notes.map(({ suggestion }) => suggestion?.text));
  return TARGETS[target].suggestions.filter(({ text }) => !sent.has(text));
}
