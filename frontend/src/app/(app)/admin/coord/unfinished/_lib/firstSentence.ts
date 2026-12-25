/**
 * The page's first sentence: does closing work, and does anything need you?
 *
 * It is built from statements. What only the reader can do comes first, then
 * what has stopped, then what works, then what is not known, then the counts.
 * A statement is made only from what was read: "on all 3 computers" needs all
 * three, and "Nothing needs you" needs everything that could.
 */

import type { HealthStripLevel } from "@/components/console";
import { joinNames } from "@/lib/join-names";
import {
  allLeftOpen,
  isOldAlarm,
  isPile,
  othersInPile,
  PILE_OVER,
  repairNote,
  type ClosingKind,
} from "./closingStatus";
import {
  canAskReader,
  isPartlyRead,
  needsPerson,
  nothingIsKnown,
  type ComputerView,
} from "./computerView";
import { heldReason, reasonsAreKnown, whoEnds } from "./heldReasons";
import { isSilent, type Computer, type Last30Days } from "./leftOpenRead";
import { clockTime, counted, isOverADay, sinceWhen } from "./words";

/** What is known about finished sessions whose tab is still open. */
export type LeftOpenState =
  | { kind: "reading" }
  | { kind: "failed" }
  /** That coord does not know the question. */
  | { kind: "too_old" }
  | {
      kind: "read";
      computers: readonly ComputerView[];
      /** False when there are more sessions than were read. */
      complete: boolean;
      /** Null = not read. */
      last30Days: Last30Days | null;
      /** When this was read, if reading it again failed since; else null. */
      staleSince: number | null;
    };

/** What is known about closed sessions that still have work left. */
export type ClosedWorkState =
  | { kind: "reading" }
  | { kind: "unknown" }
  | {
      kind: "read";
      count: number;
      /** Coord cut the list off, so there are at least this many. */
      atLeast: boolean;
      staleSince: number | null;
    };

/** Whether closed sessions are resumed automatically. */
export type ResumingState = "reading" | "unknown" | "on" | "off";

export interface FirstSentenceInput {
  leftOpen: LeftOpenState;
  closedWork: ClosedWorkState;
  resuming: ResumingState;
  /** The read behind `ComputerView.own`. */
  ownership: "reading" | "failed" | "read";
  now: number;
}

export interface FirstSentence {
  level: HealthStripLevel;
  headline: string;
  /** Everything after the first statement; empty when there is no more. */
  detail: string;
}

interface Statement {
  /** Red: only a person can end it. Amber: something else will, or unknown. */
  level: "red" | "amber" | "calm";
  text: string;
}

const red = (text: string): Statement => ({ level: "red", text });
const amber = (text: string): Statement => ({ level: "amber", text });
const calm = (text: string): Statement => ({ level: "calm", text });

function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
}

function hosts(views: readonly ComputerView[]): string {
  return joinNames(views.map((view) => view.computer.hostname));
}

function ofKind(
  views: readonly ComputerView[],
  ...kinds: ClosingKind[]
): ComputerView[] {
  return views.filter((view) => kinds.includes(view.closing.kind));
}

/** "12 sessions that finished more than three hours ago are still open" */
function stillOpen(n: number): string {
  return `${counted(n, "session")} that finished more than three hours ago ${n === 1 ? "is" : "are"} still open`;
}

/** ", 2 of them in another organisation", where some of a pile are. */
function ofOthers(computer: Computer): string {
  const others = othersInPile(computer);
  if (others === 0) return "";
  return `, ${computer.leftOpen === 0 ? "all" : others} of them in another organisation`;
}

/** More than a few that are a day old. */
function hasOldPile({ computer, closing }: ComputerView): boolean {
  return closing.kind !== "not_heard" && (computer.overADay ?? 0) > PILE_OVER;
}

/** Halted for longer than the hourly job should need to end it. */
function isLongHalted({ computer, closing }: ComputerView, now: number) {
  return (
    (closing.kind === "paused" || closing.kind === "settings_unreadable") &&
    isOverADay(computer.closingSince, now)
  );
}

/** After a day without a repair it is the reader's to know. */
function isOld(view: ComputerView, now: number): boolean {
  return (
    hasOldPile(view) ||
    isLongHalted(view, now) ||
    isOldAlarm(view.computer, now)
  );
}

function oldPile({ computer, closing, own }: ComputerView, now: number) {
  const open = `${counted(computer.overADay ?? 0, "session")} that finished over a day ago are still open on ${computer.hostname}.`;
  if (closing.kind === "too_old") {
    return `${open} The runner there is too old to close them. ${own === true ? "Restart it when it suits you." : "Its owner can restart it."}`;
  }
  if (closing.kind === "switched_off") {
    return `${open} Closing is switched off there ${sinceWhen(computer.closingSince, now)}. Only ${own === true ? "you" : "its owner"} can switch it on again.`;
  }
  const { overADayTopReason: word } = computer;
  if (word === undefined) {
    return `${open} What holds most of them could not be read.`;
  }
  if (word === null) return `${open} No reason was reported.`;
  const reason = heldReason(word);
  return `${open} What holds most of them: ${lowerFirst(reason.says)}. ${whoEnds(reason, own)}`;
}

/** What only the reader can do about closing on one of their own computers. */
function forYourComputer(view: ComputerView, now: number): string | null {
  const { hostname, closingSince, overADayTopReason: word } = view.computer;
  const pile = hasOldPile(view) ? oldPile(view, now) : null;
  switch (view.closing.kind) {
    case "switched_off":
      return (
        pile ??
        `Closing is switched off on ${hostname} ${sinceWhen(closingSince, now)}. Only you can switch it on again.`
      );
    case "too_old":
      // Without a pile, one sentence names all of these computers.
      return pile;
    default:
      return word && heldReason(word).needsPerson ? pile : null;
  }
}

/** What only the reader can do. */
function forYou(
  views: readonly ComputerView[],
  { closedWork, resuming, now }: FirstSentenceInput
): Statement[] {
  const statements: Statement[] = [];
  const mine = views.filter((view) => view.own === true);
  for (const view of mine) {
    const text = forYourComputer(view, now);
    if (text !== null) statements.push(red(text));
  }

  const restart = ofKind(mine, "too_old").filter((view) => !hasOldPile(view));
  if (restart.length > 0) {
    const [runner, are] =
      restart.length === 1 ? ["runner", "it is"] : ["runners", "they are"];
    statements.push(
      red(
        `Restart the ${runner} on ${hosts(restart)}: ${are} too old to close tabs.`
      )
    );
  }

  const withTabs = mine.filter(
    (view) => canAskReader(view) && view.sessions.some(needsPerson)
  );
  const tabs = withTabs.flatMap((view) => view.sessions.filter(needsPerson));
  if (tabs.length > 0) {
    statements.push(
      red(
        `${counted(tabs.length, "tab")} on ${hosts(withTabs)} ${tabs.length === 1 ? "has" : "have"} unsent text or an open dialog. Only you can end that, in the tab.`
      )
    );
  }

  const waiting = views.reduce(
    (sum, { computer }) => sum + (computer.waitingForAnswer?.length ?? 0),
    0
  );
  if (waiting > 0) {
    statements.push(
      red(
        `${counted(waiting, "session waits", "sessions wait")} for your answer.`
      )
    );
  }

  // Amber: somebody chose that setting, and the list is there to work through.
  if (
    closedWork.kind === "read" &&
    closedWork.count > 0 &&
    resuming === "off"
  ) {
    statements.push(
      amber(
        `${closedCount(closedWork)} work left, and nothing resumes ${closedWork.count === 1 ? "it" : "them"}: automatic resuming is off.`
      )
    );
  }
  return statements;
}

/** What has stopped on one computer, and who is on it. */
function stoppedOn(view: ComputerView, now: number): (string | null)[] {
  const { computer, closing, own } = view;
  const host = computer.hostname;
  const since = sinceWhen(computer.closingSince, now);
  // On the reader's own computer these stand among what only they can do.
  const said = own === true && forYourComputer(view, now) !== null;
  if (said) return [];
  if (hasOldPile(view)) return [oldPile(view, now)];
  const long = isLongHalted(view, now);
  switch (closing.kind) {
    case "stopped":
      return [
        `Closing has stopped on ${host}: ${stillOpen(allLeftOpen(computer))}${ofOthers(computer)}.`,
        repairNote(computer, now),
      ];
    // A pile is news also where nothing is known about closing itself.
    case "piled_up":
    case "silent":
    case "unread":
      return isPile(computer)
        ? [
            `${stillOpen(allLeftOpen(computer))} on ${host}${ofOthers(computer)}.`,
            repairNote(computer, now),
          ]
        : [];
    case "paused":
      return [
        `Closing ${long ? "has been" : "is"} paused on ${host} ${since}, because a tab was closed there with work left.`,
        long
          ? "In a day the hourly job has not lifted the pause."
          : "The hourly job lifts the pause once it has the cause.",
      ];
    case "settings_unreadable":
      return [
        `Closing has stopped on ${host} ${since}: the settings file there cannot be read.`,
        long
          ? "In a day the hourly job has not repaired it."
          : "The hourly job ends this.",
      ];
    case "switched_off":
      return [
        `Closing is switched off on ${host} ${since}.`,
        "Only its owner can switch it on again.",
      ];
    case "off":
      return [
        `Closing is off on ${host} ${since}.`,
        whoEnds(heldReason("closing_off"), own),
      ];
    case "too_old":
      return own === true
        ? []
        : [
            `The runner on ${host} is too old to close tabs.`,
            "Its owner can restart it.",
          ];
    default:
      return [];
  }
}

/** What has stopped, first where nothing has ended it for a day. */
function stopped(views: readonly ComputerView[], now: number): Statement[] {
  const old = (view: ComputerView) => isOld(view, now);
  return [...views.filter(old), ...views.filter((view) => !old(view))]
    .map((view) =>
      stoppedOn(view, now)
        .filter((part) => part !== null)
        .join(" ")
    )
    .filter((text) => text !== "")
    .map(amber);
}

/** A computer coord has not heard from, with what it last said. */
function notHeard({ computer }: ComputerView, now: number): string {
  const { hostname, heard, heardAt, leftOpen } = computer;
  if (heard === "never") {
    return `${hostname} has never been heard from, so what is open there is not known.`;
  }
  const silence = `${hostname} has not been heard from ${sinceWhen(heardAt, now)}`;
  return leftOpen === undefined
    ? `${silence}, so what is open there is not known.`
    : `${silence}; ${counted(leftOpen, "session was", "sessions were")} left open there then.`;
}

/** Kinds whose own statement already says that the reasons are missing. */
const NO_REASONS_EXPECTED: ReadonlySet<ClosingKind> = new Set<ClosingKind>([
  "too_old",
  "not_heard",
  "unread",
]);

/** What was not read, or not lately. */
function notKnown(
  views: readonly ComputerView[],
  complete: boolean,
  { closedWork, resuming, ownership, now }: FirstSentenceInput
): Statement[] {
  const texts = ofKind(views, "not_heard").map((view) => notHeard(view, now));

  const silent = ofKind(views, "silent");
  if (silent.length > 0) {
    texts.push(
      `Whether closing works on ${hosts(silent)} is not known: nothing was reported about it yet.`
    );
  }
  const unread = ofKind(views, "unread");
  if (unread.length > 0) {
    texts.push(`Whether closing works on ${hosts(unread)} could not be read.`);
  }
  // Of the others it was said above that nothing about them is known.
  const partly = views.filter(
    ({ computer, closing }) =>
      closing.kind !== "unread" && !nothingIsKnown(computer)
  );
  const uncounted = partly.filter(
    ({ computer }) => computer.leftOpen === undefined
  );
  if (uncounted.length > 0) {
    texts.push(
      `How many sessions are left open on ${hosts(uncounted)} could not be read.`
    );
  }
  const answers = partly.filter(
    ({ computer }) => computer.waitingForAnswer === undefined
  );
  if (answers.length > 0) {
    texts.push(
      `Whether sessions on ${hosts(answers)} wait for your answer could not be read.`
    );
  }
  // Of a silent computer it was said above how old its figures are.
  const heard = partly.filter(({ computer }) => !isSilent(computer));
  const partlyRead = heard.filter(
    ({ computer }) => computer.leftOpen !== undefined && isPartlyRead(computer)
  );
  if (partlyRead.length > 0) {
    texts.push(`Not everything about ${hosts(partlyRead)} could be read.`);
  }
  const short = heard.filter(({ unlisted }) => unlisted > 0);
  if (!complete) {
    texts.push("There are more of these sessions than were read.");
  } else if (short.length > 0) {
    texts.push(
      `Coord counts more of these sessions on ${hosts(short)} than it lists.`
    );
  }

  const unexplained = views
    .filter(
      (view) =>
        view.own !== false && !NO_REASONS_EXPECTED.has(view.closing.kind)
    )
    .flatMap((view) => view.sessions)
    .filter((session) => !reasonsAreKnown(session.held)).length;
  if (unexplained > 0) {
    texts.push(
      `What holds ${counted(unexplained, "open tab")} is not known; ${unexplained === 1 ? "it" : "one of them"} may need you.`
    );
  }
  if (ownership === "failed" && views.some(mayNeedItsOwner)) {
    texts.push("Which of these computers are yours could not be read.");
  }

  if (closedWork.kind === "unknown") {
    texts.push("Whether closed sessions have work left is not known.");
  } else if (closedWork.kind === "read") {
    if (closedWork.staleSince !== null) {
      texts.push(
        `The closed sessions could not be read again since ${clockTime(closedWork.staleSince, now)}.`
      );
    }
    if (closedWork.count > 0 && resuming === "unknown") {
      texts.push(
        "Whether closed sessions are resumed automatically could not be read."
      );
    }
  }
  return texts.map(amber);
}

/** Something there may need the computer's owner, whoever that is. */
function mayNeedItsOwner(view: ComputerView): boolean {
  return (
    view.closing.kind !== "works" ||
    hasOldPile(view) ||
    view.sessions.some(needsPerson)
  );
}

function closedCount({
  count,
  atLeast,
}: Extract<ClosedWorkState, { kind: "read" }>): string {
  return `${atLeast ? "At least " : ""}${counted(count, "closed session has", "closed sessions have")}`;
}

function counts(
  views: readonly ComputerView[],
  { closedWork, resuming }: FirstSentenceInput
): Statement[] {
  const statements: Statement[] = [];
  const working = ofKind(views, "works");
  const open = working.reduce(
    (sum, { computer }) => sum + (computer.leftOpen ?? 0),
    0
  );
  if (open > 0 && working.length === views.length) {
    statements.push(calm(`${stillOpen(open)}.`));
  }
  if (closedWork.kind === "read") {
    if (closedWork.count === 0) {
      statements.push(calm("No closed session has work left."));
    } else if (resuming !== "off") {
      statements.push(calm(`${closedCount(closedWork)} work left.`));
    }
  }
  return statements;
}

/**
 * Where closing works; null when it works nowhere. Once something has stopped,
 * that is the news, and the lines below say where it still works.
 */
function works(
  views: readonly ComputerView[],
  somethingStopped: boolean
): Statement | null {
  const working = ofKind(views, "works");
  if (working.length === 0) return null;
  if (working.length < views.length) {
    if (somethingStopped) return null;
    return calm(
      `Closing works on ${working.length <= 3 ? hosts(working) : `${working.length} of ${views.length} computers`}.`
    );
  }
  const where =
    views.length === 1
      ? hosts(views)
      : views.length === 2
        ? "both computers"
        : `all ${views.length} computers`;
  return calm(`Finished sessions close by themselves on ${where}.`);
}

/** Whether all that could need the reader was read, and none of it does. */
function nothingNeedsYou(
  views: readonly ComputerView[],
  { leftOpen, closedWork, resuming, ownership, now }: FirstSentenceInput,
  you: readonly Statement[],
  unknown: readonly Statement[]
): boolean {
  const unclaimedPile = ofKind(views, "stopped", "piled_up").some(
    ({ computer }) => clockTime(computer.alarm?.claimedAt, now) === null
  );
  // The reader may be the one who switched it off.
  const mayBeSwitchedOff = ofKind(views, "off").some(
    ({ own }) => own !== false
  );
  return (
    leftOpen.kind === "read" &&
    leftOpen.staleSince === null &&
    views.length > 0 &&
    closedWork.kind === "read" &&
    (closedWork.count === 0 || resuming === "on") &&
    you.length === 0 &&
    unknown.length === 0 &&
    !unclaimedPile &&
    !mayBeSwitchedOff &&
    !views.some((view) => isOld(view, now)) &&
    (ownership === "read" || !views.some(mayNeedItsOwner))
  );
}

/** Green is a claim too: only when it was read that nothing needs the reader. */
function compose(
  statements: readonly Statement[],
  nothingNeeded: boolean
): FirstSentence {
  const has = (level: Statement["level"]) =>
    statements.some((statement) => statement.level === level);
  const [first, ...rest] = statements;
  return {
    level: has("red")
      ? "red"
      : has("amber") || !nothingNeeded
        ? "amber"
        : "green",
    headline: first?.text ?? "",
    detail: rest.map((statement) => statement.text).join(" "),
  };
}

const NOT_READ: Readonly<
  Record<Exclude<LeftOpenState["kind"], "read">, string>
> = {
  reading: "Reading which finished sessions are still open…",
  failed: "Which finished sessions are still open is UNKNOWN: the read failed.",
  too_old:
    "Coord is too old to tell which finished sessions are still open. It can after its next update.",
};

export function firstSentence(input: FirstSentenceInput): FirstSentence {
  const { leftOpen, now } = input;
  if (leftOpen.kind !== "read") {
    return compose(
      [
        amber(NOT_READ[leftOpen.kind]),
        ...forYou([], input),
        ...notKnown([], true, input),
        ...counts([], input),
      ],
      false
    );
  }

  const views = leftOpen.computers;
  const you = forYou(views, input);
  const halted = stopped(views, now);
  const unknown = notKnown(views, leftOpen.complete, input);
  const nothingNeeded = nothingNeedsYou(views, input, you, unknown);
  const statements: (Statement | null)[] = [
    leftOpen.staleSince === null
      ? null
      : amber(
          `Coord could not be read again; this is what it said at ${clockTime(leftOpen.staleSince, now)}.`
        ),
    ...you,
    ...halted,
    views.length === 0
      ? amber("Coord knows no computer, so whether closing works is not known.")
      : works(views, halted.length > 0),
    nothingNeeded ? calm("Nothing needs you.") : null,
    ...unknown,
    ...counts(views, input),
  ];
  return compose(
    statements.filter((statement) => statement !== null),
    nothingNeeded
  );
}
