/**
 * What holds a finished tab open, in the words of this page.
 *
 * The one map from a reason word to what the operator reads: what the line
 * says, who ends it, and what would end together with the tab. The runner
 * reports the words and coord passes them on. A word that is not in the map is
 * shown as it is.
 */

export interface HeldReason {
  /** What the line says about the tab. No full stop. */
  says: string;
  /** Who ends it, and when, for the computer's owner. A sentence. */
  endedBy: string;
  /** The same for anybody else, where the owner's sentence says "you". */
  endedByForOthers?: string;
  /** The same reason for several tabs, read after their number. */
  counted: string;
  /** Only a person can end it. */
  needsPerson: boolean;
  /**
   * What exists only in the tab and would end with it. Null when nothing does:
   * files, branches and the conversation outlive a tab.
   */
  endsWithTab: string | null;
}

const HOURLY_JOB = "The hourly job ends this.";
const IN_THE_TAB = {
  endedBy: "Only you can end this, in the tab.",
  endedByForOthers: "Only somebody at that computer can end this, in the tab.",
  needsPerson: true,
};
const NO_EXIT: HeldReason = {
  says: "It did not exit when asked",
  endedBy: HOURLY_JOB,
  counted: "that did not exit when asked",
  needsPerson: false,
  endsWithTab: "Whatever kept it from exiting when it was asked",
};

const REASONS: Readonly<Record<string, HeldReason>> = {
  background_work: {
    says: "A command, an agent or a monitor is still running",
    endedBy:
      "It ends by itself; after three hours the hourly job asks the session about it.",
    counted: "still running a command, an agent or a monitor",
    needsPerson: false,
    endsWithTab: "The command, agent or monitor that is still running in it",
  },
  wake_up_pending: {
    says: "It has set itself a wake-up",
    endedBy: "It ends by itself, ten minutes after the wake-up.",
    counted: "with a wake-up set",
    needsPerson: false,
    endsWithTab: "The wake-up it has set itself",
  },
  person_present: {
    says: "Somebody typed in this tab, or had it in front, within the last hour",
    endedBy: "It ends by itself, an hour after that.",
    counted: "that somebody used within the last hour",
    needsPerson: false,
    endsWithTab: "Whatever somebody is doing in it right now",
  },
  dialog_open: {
    ...IN_THE_TAB,
    says: "A dialog is open in the tab",
    counted: "with an open dialog",
    endsWithTab: "The open dialog, without an answer",
  },
  unsent_text: {
    ...IN_THE_TAB,
    says: "There is unsent text in it",
    counted: "with unsent text",
    endsWithTab: "The unsent text",
  },
  repeating_schedule: {
    says: "It runs a repeating job",
    endedBy: "The hourly job asks the session whether the job is still wanted.",
    counted: "running a repeating job",
    needsPerson: false,
    endsWithTab: "Its repeating job",
  },
  first_ci_result: {
    says: "Its pull request has no first CI result yet",
    endedBy: "It ends by itself, at most two hours after the finish.",
    counted: "with no first CI result yet",
    needsPerson: false,
    endsWithTab: "Its wait for the first CI result of its pull request",
  },
  own_unsaved_work: {
    says: "Work in its own worktree exists only there",
    endedBy: HOURLY_JOB,
    counted: "with work that exists only on that computer",
    needsPerson: false,
    endsWithTab: null,
  },
  finish_taken_back: {
    says: "It went on working after it reported finished",
    endedBy: HOURLY_JOB,
    counted: "that went on working after the finish",
    needsPerson: false,
    endsWithTab: "Anything it is still doing after its finish",
  },
  activity_unreadable: {
    says: "The runner cannot tell whether it is working",
    endedBy: HOURLY_JOB,
    counted: "that may still be working: the runner cannot tell",
    needsPerson: false,
    endsWithTab:
      "Whatever it is doing: the runner cannot tell whether it is working",
  },
  exit_refused: NO_EXIT,
  exit_stuck: NO_EXIT,
  coord_not_finished: {
    says: "Its finish was not taken",
    endedBy: HOURLY_JOB,
    counted: "whose finish was not taken",
    needsPerson: false,
    endsWithTab: null,
  },
  coord_unreadable: {
    says: "Its runner has lost contact",
    endedBy: HOURLY_JOB,
    counted: "on a runner that has lost contact",
    needsPerson: false,
    endsWithTab: null,
  },
  closing_paused: {
    says: "Closing is paused",
    endedBy: "The hourly job ends this, once it has the cause.",
    counted: "held because closing is paused",
    needsPerson: false,
    endsWithTab: null,
  },
  overlord_exempt: {
    says: "Its user keeps it open (“Hands off”)",
    endedBy: "It stays open until you close it or press “Hands off” again.",
    endedByForOthers:
      "It stays open until its user closes it or presses “Hands off” again.",
    counted: "that their user keeps open",
    needsPerson: false,
    endsWithTab: null,
  },
  overlord_exemption_unreadable: {
    says: "Whether its user pressed “Hands off” for it could not be read",
    endedBy: HOURLY_JOB,
    counted: "whose “Hands off” could not be read",
    needsPerson: false,
    endsWithTab: null,
  },
  // One switch holds every tab there, so the computer's line asks a person for
  // it, and not every session again.
  closing_off: {
    says: "Closing is off",
    endedBy: "Unless you switched it off yourself, the hourly job ends this.",
    endedByForOthers:
      "Unless its owner switched it off, the hourly job ends this.",
    counted: "held because closing is off",
    needsPerson: false,
    endsWithTab: null,
  },
};

const SWITCH_IT_ON = {
  endedBy: "Only you can switch it on again.",
  endedByForOthers: "Only its owner can switch it on again.",
};

/** What paused closing: a close that ended something. */
export const FALSE_CLOSE = "false_close";
/** What paused closing when it was not a close that ended something. */
export const MEMORY_UNREADABLE = "memory_unreadable";
export const NO_MEMORY =
  "the runner's memory of its finished sessions could not be read";

/** `<word>:<source>`: what switched closing off, or paused it. */
const STOPPED_BY: Readonly<Record<string, Partial<HeldReason>>> = {
  "closing_off:setting": {
    ...SWITCH_IT_ON,
    says: "Closing is switched off in the saved setting",
  },
  "closing_off:machine_switch": {
    ...SWITCH_IT_ON,
    says: "Closing is switched off by the computer's own switch",
  },
  "closing_off:settings_unreadable": {
    says: "Closing has stopped: the settings file cannot be read",
    endedBy: HOURLY_JOB,
    endedByForOthers: undefined,
    counted: "held because the settings file there cannot be read",
  },
  [`closing_paused:${FALSE_CLOSE}`]: {
    says: "Closing is paused: a tab was closed there with work left",
  },
  [`closing_paused:${MEMORY_UNREADABLE}`]: {
    says: `Closing is paused: ${NO_MEMORY}`,
  },
};

/** The runner there never reports what holds a tab. */
const TOO_OLD_TO_SAY: HeldReason = {
  says: "The runner there is too old to say why",
  endedBy:
    "Its next start on a newer build ends this: its own upgrade, or a restart by its owner.",
  counted: "with no reason: the runner there is too old to say why",
  needsPerson: false,
  endsWithTab:
    "Not known: the runner there does not say what is open in it. A running command, a wake-up or unsent text would end too",
};

/** The runner there does report, only not for this tab. */
const NOT_SAID: HeldReason = {
  ...TOO_OLD_TO_SAY,
  says: "The runner there has not said why",
  endedBy: "Who ends it is not known until the runner says why.",
  counted: "with no reason reported yet",
};

/** Coord's answer did not carry the reasons. */
const UNREAD: HeldReason = {
  ...TOO_OLD_TO_SAY,
  says: "What holds it could not be read",
  endedBy: "Who ends it is not known.",
  counted: "whose reason could not be read",
};

/** The part before the colon, and the rest when there is one. */
function splitReasonWord(word: string): {
  name: string;
  source: string | null;
} {
  const colon = word.indexOf(":");
  if (colon < 0) return { name: word, source: null };
  return { name: word.slice(0, colon), source: word.slice(colon + 1) || null };
}

/** A reason word in the words of the page. */
export function heldReason(word: string): HeldReason {
  const { name, source } = splitReasonWord(word);
  const known = Object.hasOwn(REASONS, name) ? REASONS[name] : undefined;
  if (known === undefined) {
    return {
      says: `Held by “${word}”`,
      endedBy:
        "This page does not know that word, so it cannot say who ends it.",
      counted: `held by “${word}”`,
      needsPerson: false,
      endsWithTab: `Whatever “${word}” stands for: this page does not know that word`,
    };
  }
  if (source === null) return known;
  if (Object.hasOwn(STOPPED_BY, word)) {
    return { ...known, ...STOPPED_BY[word] };
  }
  return { ...known, says: `${known.says} (${source})` };
}

/** Whether the reasons were reported and this page knows every word. */
export function reasonsAreKnown(
  held: { reasons: readonly string[] } | null | undefined
): boolean {
  if (held === null || held === undefined) return false;
  return held.reasons.every((word) =>
    Object.hasOwn(REASONS, splitReasonWord(word).name)
  );
}

/**
 * Everything that holds one tab, the deciding reason first, no sentence twice.
 * `held` is null when no computer reported a reason and undefined when it was
 * not read; `runnerReports` says whether the runner there reports at all,
 * which decides what that silence means.
 */
export function whatHolds(
  held: { reasons: readonly string[] } | null | undefined,
  runnerReports: boolean
): HeldReason[] {
  if (held === undefined) return [UNREAD];
  if (held === null) return [runnerReports ? NOT_SAID : TOO_OLD_TO_SAY];
  const bySentence = new Map<string, HeldReason>();
  for (const reason of held.reasons.map(heldReason)) {
    if (!bySentence.has(reason.says)) bySentence.set(reason.says, reason);
  }
  return [...bySentence.values()];
}

/** Who ends it, for this reader. `own`: the computer is the reader's. */
export function whoEnds(reason: HeldReason, own: boolean | null): string {
  if (own === true) return reason.endedBy;
  return reason.endedByForOthers ?? reason.endedBy;
}
