/** The lists of plans that the page "Subprojects" shows, and their words. */

import { STOPPED_SECTIONS, type StoppedSectionId } from "./stoppedPlans";

/** In the order of the page. */
export const PLAN_LISTS = [
  "needs_you",
  "stopped",
  "blocked",
  ...STOPPED_SECTIONS,
  "ends_after_wait",
] as const;
export type PlanListId = (typeof PLAN_LISTS)[number];

interface PlanListWords {
  title: string;
  /** One or two sentences about all of its plans. */
  says: string;
}

const OF_THE_STOPPED: Record<StoppedSectionId, PlanListWords> = {
  one_left: {
    title: "One phase not confirmed",
    says: "It may be done: a check or a decision leaves no pull request.",
  },
  several_left: {
    title: "Several phases not confirmed",
    says: "The plans with the fewest missing phases come first.",
  },
  none_confirmed: {
    title: "No phase confirmed",
    says: "Some of these plans may be done. Some may no longer be needed.",
  },
  no_phases: {
    title: "Without phases",
    says: "They name no phases, so this list cannot say how far they are. A landed pull request may still cover all of a plan; its page says so.",
  },
  could_not_read: {
    title: "Could not be read",
    says: "What these plans are missing is not known. The page of a plan may say more.",
  },
  still_reading: {
    title: "Still being read",
    says: "Coord is still reading how far these plans are.",
  },
  needs_closing: {
    title: "Only need closing",
    says: "Every phase is confirmed. Nobody marked these plans as shipped.",
  },
  say_finished: {
    title: "Say they are finished",
    says: "Their own text says so, but nothing confirms every phase. They need a check, not work.",
  },
};

export const PLAN_LIST_WORDS: Record<PlanListId, PlanListWords> = {
  needs_you: {
    title: "Need you",
    says: "Only you can answer these. The longest wait comes first.",
  },
  stopped: {
    title: "Stopped",
    says: "Nothing is set to start these plans. The newest change comes first.",
  },
  blocked: {
    title: "Blocked",
    says: "Marked as blocked, and nothing is set to start them. They are not counted as stopped.",
  },
  ...OF_THE_STOPPED,
  ends_after_wait: {
    title: "Waiting, but nothing starts afterwards",
    says: "What they wait for can still happen. Afterwards nothing is set to start them. They are not counted as stopped.",
  },
};

/** The list that an address asks for. */
export function planListOf(show: string | null): PlanListId | null {
  return PLAN_LISTS.find((id) => id === show) ?? null;
}

export const planListHref = (id: PlanListId): string =>
  `/admin/coord/subprojects?show=${id}`;
