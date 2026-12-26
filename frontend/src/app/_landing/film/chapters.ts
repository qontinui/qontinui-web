/**
 * The film's seven chapters, as data. The page reads this for the chapter buttons and for the
 * written version under the film; the composition reads it for its timing. No Remotion import here,
 * so the page can use it without loading the player.
 *
 * Times are seconds. `text` is the written version of the chapter: everything a person who does not
 * watch the film needs to know from it.
 */

export type ChapterId =
  | "describe"
  | "context"
  | "plan"
  | "report"
  | "build"
  | "morning"
  | "day14";

export interface Beat {
  /** Seconds into the chapter. */
  at: number;
  line: string;
  /** When the line leaves, if before the next one or the chapter's end. */
  until?: number;
}

export interface Chapter {
  id: ChapterId;
  /** Label on the chapter button. */
  title: string;
  day: string;
  from: number;
  seconds: number;
  /** The narration: one line on screen at a time. */
  beats: readonly Beat[];
  text: string;
}

const CHAPTERS_IN_ORDER: ReadonlyArray<Omit<Chapter, "from">> = [
  {
    id: "describe",
    title: "Your prompt",
    day: "Day 0",
    seconds: 11,
    beats: [{ at: 0.5, line: "You write down what you want built." }],
    text: "A consulting company of 100 people wants its consultants to chat with any project they are allowed to see, and to make slides and reports from project files and company knowledge. Every answer should name its source. Someone there types exactly that.",
  },
  {
    id: "context",
    title: "Your files",
    day: "Day 0",
    seconds: 12.2,
    beats: [
      {
        at: 0.3,
        line: "You add what Qontinui should know about your company.",
      },
      { at: 4, line: "You send it. Qontinui takes it from here." },
      {
        at: 7.2,
        until: 11.4,
        line: "It reads who works there, who may see what, and your projects.",
      },
    ],
    text: "They add documents that give background: the list of employees and what each may see, the list of projects, the house style, a slide template, past proposals. Then they press Send, and Qontinui reads it all.",
  },
  {
    id: "plan",
    title: "It plans",
    day: "Day 0",
    seconds: 11.5,
    beats: [
      { at: 0.3, line: "Qontinui takes the idea apart and plans every piece." },
      {
        at: 4.7,
        line: "Then it plays the whole project through in its digital twin, again and again.",
      },
    ],
    text: "Qontinui breaks the product into parts and plays the whole project through in its digital twin, again and again, to see how long it is likely to take and what it is likely to cost.",
  },
  {
    id: "report",
    title: "First report",
    day: "Day 0",
    seconds: 13,
    beats: [
      {
        at: 0.4,
        line: "Your first report: the plan, the timeline and the expected total cost.",
      },
      {
        at: 7.1,
        until: 11.8,
        line: "Nothing starts until you add a credit card.",
      },
    ],
    text: "The first report arrives: the project plan, the timeline and the expected total cost. Nothing has been built or charged. When the customer adds a credit card, the work begins.",
  },
  {
    id: "build",
    title: "It builds",
    day: "First night",
    seconds: 12,
    beats: [
      {
        at: 0.6,
        line: "Qontinui sets up the code repositories and a space of your own.",
      },
      {
        at: 5,
        line: "It writes, tests, reviews and fixes through the night, on its own.",
      },
    ],
    text: "Qontinui sets up the code repositories, where the software is kept, and the company's own Qontinui tenant, a space for this project alone. Then it starts building. Everything on its side runs by itself: writing, testing, reviewing and fixing.",
  },
  {
    id: "morning",
    title: "Next day",
    day: "Day 1",
    seconds: 9.9,
    beats: [
      {
        at: 0.5,
        line: "The next day, your page shows the work done, the progress and the cost so far.",
      },
      { at: 5.7, line: "It is updated every day." },
    ],
    text: "The next day the customer's page shows the past day's work, an updated timeline with progress markers and the cost so far. It is updated like this every day.",
  },
  {
    id: "day14",
    title: "You use it",
    day: "Day 14",
    seconds: 33.3,
    beats: [
      { at: 0.4, line: "By day 14 there is something you can use." },
      {
        at: 3.9,
        line: "It is not finished, but you can already work with it.",
      },
      {
        at: 9.3,
        line: "Every answer names its source. One click makes the slides.",
      },
      {
        at: 15,
        line: "Click anything on a screenshot and write what should change.",
      },
      {
        at: 22.4,
        until: 29.9,
        line: "Or ask for something new. A large change comes with a new timeline and cost.",
      },
    ],
    text: "By day 14 the page links to a working application. It is not finished, but parts of it can be used: every answer names its source, and one click makes slides from it. The customer also gets screenshots, can click anything on them to say what should change, and can give general instructions for the whole project. A large change comes back with a new timeline and a new cost estimate to accept or decline.",
  },
];

let clock = 0;
export const CHAPTERS: readonly Chapter[] = CHAPTERS_IN_ORDER.map((chapter) => {
  const from = clock;
  clock += chapter.seconds;
  return { ...chapter, from };
});
export const FILM_SECONDS = clock;
/** From here on the film shows its closing card, and the page puts its two buttons on it. */
export const CLOSING_AT = FILM_SECONDS - 3.3;
/** Seconds as "1:05". */
export const timeText = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
export const FILM_LENGTH = timeText(FILM_SECONDS);

export function chapterAt(seconds: number): Chapter {
  const found = [...CHAPTERS]
    .reverse()
    .find((chapter) => seconds >= chapter.from);
  const first = CHAPTERS[0];
  if (!first) throw new Error("the film has no chapters");
  return found ?? first;
}

export function chapterById(id: ChapterId): Chapter {
  const found = CHAPTERS.find((chapter) => chapter.id === id);
  if (!found) throw new Error(`no chapter ${id}`);
  return found;
}
