/**
 * The example project in the film and in the live screen below it. Halvorn is invented, and so are
 * its people, its projects and its days. The price is the one Qontinui advertises for a program like
 * this. Wherever these figures show, the page says both.
 */

/** Stands in the film and on the live screen, so that both say the same about the price. */
export const EXAMPLE_LABEL =
  "Example project. The price is ours, plus VAT; company, people and days are invented.";

export const COMPANY = "Halvorn";
export const PRODUCT = "Halvorn Desk";

export const PROMPT =
  "We are Halvorn, a consulting company of 100 people. Our consultants want to chat with any project they are allowed to see, and make slides and reports from project files and company knowledge. Every answer names its source.";

/** What Qontinui takes from the prompt: phrase in `PROMPT` → what it notes. */
export const UNDERSTOOD: ReadonlyArray<{
  phrase: string;
  note: string;
  hue: number;
}> = [
  { phrase: "100 people", note: "For 100 people", hue: 0.05 },
  { phrase: "allowed to see", note: "Access per project", hue: 0.32 },
  { phrase: "slides and reports", note: "Makes documents", hue: 0.56 },
  { phrase: "company knowledge", note: "Your own files", hue: 0.8 },
  { phrase: "names its source", note: "Shows sources", hue: 1 },
];

export type FileKind = "people" | "projects" | "style" | "slides" | "proposals";
export const FILES: ReadonlyArray<{
  kind: FileKind;
  name: string;
  found: string;
  hue: number;
}> = [
  {
    kind: "people",
    name: "Employees and access.xlsx",
    found: "100 people, 6 roles",
    hue: 0.04,
  },
  { kind: "projects", name: "Projects.xlsx", found: "37 projects", hue: 0.3 },
  { kind: "style", name: "House style.pdf", found: "1 house style", hue: 0.55 },
  {
    kind: "slides",
    name: "Slide template.pptx",
    found: "14 slide layouts",
    hue: 0.78,
  },
  {
    kind: "proposals",
    name: "Past proposals.zip",
    found: "212 documents",
    hue: 1,
  },
];

export const PEOPLE = [
  "Ada Brandt",
  "Jonas Reyes",
  "Mei Tan",
  "Omar Haddad",
  "Priya Nair",
];

/** A part of the work: a branch of the plan's tree, then a bar on every timeline. */
export interface Phase {
  name: string;
  from: number;
  to: number;
  hue: number;
}
export const PHASES: readonly Phase[] = [
  { name: "Sign-in and access", from: 0, to: 12, hue: 0.02 },
  { name: "Your files, searchable", from: 1, to: 40, hue: 0.22 },
  { name: "Chat with a project", from: 4, to: 76, hue: 0.42 },
  { name: "Slides and reports", from: 8, to: 104, hue: 0.62 },
  { name: "Company knowledge", from: 64, to: 122, hue: 0.8 },
  { name: "Final checks", from: 114, to: 136, hue: 1 },
];
/** About four and a half months: a product this size is not done in weeks (operator, 2026-12-27). */
export const FINISH_DAY = 136;
export const FINISH_RANGE = [124, 152] as const;
export const TOTAL_COST = 42_000;
export const COST_RANGE = [38_000, 47_000] as const;
/** The larger change the film asks for on day 14, and what it does to the plan. */
export const LANGUAGES: Phase = {
  name: "German and French",
  from: 88,
  to: 128,
  hue: 0.5,
};
export const NEW_FINISH_DAY = 148;
export const NEW_TOTAL_COST = 45_500;
/** The highest amount with both languages: what `COST_RANGE` allows, and the change on top. */
export const NEW_HIGHEST_COST = COST_RANGE[1] + (NEW_TOTAL_COST - TOTAL_COST);

/** Cost accrued by the end of a day, for the days the film shows. */
export function costByDay(day: number): number {
  const share = day / FINISH_DAY;
  return (
    Math.round((TOTAL_COST * (0.94 * share + 0.06 * share ** 2)) / 10) * 10
  );
}

export function money(amount: number): string {
  return `$${Math.round(amount).toLocaleString("en-US")}`;
}

/** What each day's page lists under "Since yesterday". */
export const DAILY: ReadonlyArray<{ day: number; done: readonly string[] }> = [
  {
    day: 1,
    done: [
      "Sign-in works",
      "100 people imported",
      "First screen running",
      "61 checks passed",
    ],
  },
  {
    day: 2,
    done: [
      "Access rules per project",
      "Project list",
      "Import for spreadsheets",
      "118 checks passed",
    ],
  },
  {
    day: 3,
    done: [
      "Search in project files",
      "Import for slides and PDFs",
      "2 problems found and fixed",
      "176 checks passed",
    ],
  },
  {
    day: 5,
    done: [
      "First answers from project files",
      "Sources under each answer",
      "Works on phones",
      "264 checks passed",
    ],
  },
  {
    day: 7,
    done: [
      "Answers respect access rules",
      "Conversation history",
      "Faster search",
      "341 checks passed",
    ],
  },
  {
    day: 9,
    done: [
      "Slides from an answer",
      "Charts on slides",
      "Export to PowerPoint",
      "430 checks passed",
    ],
  },
  {
    day: 11,
    done: [
      "Edit slides in place",
      "First report drafts",
      "4 problems found and fixed",
      "522 checks passed",
    ],
  },
  {
    day: 14,
    done: [
      "Slides from any conversation",
      "Sources open in one click",
      "Ready for you to try",
      "655 checks passed",
    ],
  },
];

/** The desks that a part of the work passes: planned, written, checked, tried out. */
export type DeskName = "plan" | "build" | "check" | "test";
export const DESK_NAMES: readonly DeskName[] = [
  "plan",
  "build",
  "check",
  "test",
];

const FINISH_MOVED = NEW_FINISH_DAY - FINISH_DAY;
/** The seven parts once the customer has asked for the two languages on day 14. */
export const PARTS_WITH_LANGUAGES: readonly Phase[] = [
  ...PHASES.slice(0, -1),
  LANGUAGES,
  ...PHASES.slice(-1).map((last) => ({
    ...last,
    from: last.from + FINISH_MOVED,
    to: last.to + FINISH_MOVED,
  })),
];

/**
 * Where a part is drawn, as shares of its own days. An illustration, and the page says so: the agents
 * plan, write, check and test at the same time, so a part stands at several desks at once.
 */
const AT_DESK: Record<DeskName, readonly [from: number, to: number]> = {
  plan: [0, 0.4],
  build: [0.1, 0.8],
  check: [0.2, 0.9],
  test: [0.35, 1],
};

const clampShare = (share: number) => Math.max(0, Math.min(1, share));

export interface HalvornPart {
  name: string;
  /** From 0 to 1. */
  done: number;
  desks: readonly DeskName[];
}
export interface HalvornDay {
  /** What Halvorn has paid by the end of the day. */
  bill: number;
  parts: readonly HalvornPart[];
  /** The checks that found something, the day's own included. */
  found: ReadonlyArray<{ day: number; problems: number }>;
}

/** Halvorn's side of a day, for the game: with the change of day 14, to the end on day 148. */
export function halvornOn(day: number): HalvornDay {
  const change = clampShare(
    (day - LANGUAGES.from) / (NEW_FINISH_DAY - LANGUAGES.from)
  );
  return {
    bill:
      costByDay(Math.min(day, FINISH_DAY)) +
      Math.round((change * (NEW_TOTAL_COST - TOTAL_COST)) / 10) * 10,
    parts: PARTS_WITH_LANGUAGES.map(({ name, from, to }) => {
      const share = (day - from) / (to - from);
      return {
        name,
        done: clampShare(share),
        desks: DESK_NAMES.filter(
          (desk) => share > AT_DESK[desk][0] && share < AT_DESK[desk][1]
        ),
      };
    }),
    found: DAILY.filter((daily) => daily.day <= day).flatMap((daily) =>
      daily.done.flatMap((line) => {
        const problems = /^(\d+) problems? found and fixed$/.exec(line)?.[1];
        return problems ? [{ day: daily.day, problems: Number(problems) }] : [];
      })
    ),
  };
}

/** The night of the first day, as the log beside the build shows it. */
export const NIGHT: ReadonlyArray<{ time: string; what: string }> = [
  { time: "18:02", what: "Your own tenant created" },
  { time: "18:04", what: "4 code repositories created" },
  { time: "18:31", what: "Tonight's work: 46 pieces" },
  { time: "20:15", what: "Sign-in written and tested" },
  { time: "22:48", what: "100 people imported" },
  { time: "01:37", what: "Review found 3 problems" },
  { time: "02:10", what: "All 3 fixed and checked again" },
  { time: "05:52", what: "First screen running" },
];

export const QUESTION = "What did we advise retail clients on pricing?";
export const ANSWER =
  "We advised fewer price levels and one weekly price review. Nordhaven raised its margin after dropping from nine levels to four.";
export const ANSWER_IN_SHORT =
  "Fewer price levels and one weekly price review.";
export const SOURCES = [
  "Nordhaven, final report, p. 12",
  "Retail pricing review, slide 8",
];
export const DESK_PROJECTS = [
  "Retail pricing review",
  "Hospital shift planning",
  "Port logistics study",
  "Branch network plan",
];
export const SLIDES = [
  "Fewer price levels",
  "One weekly review",
  "What it changed",
];

export const SCREEN_NOTE = "Use our layout with the dark title bar.";
export const GENERAL_NOTE =
  "People should be able to work in German and French too.";
