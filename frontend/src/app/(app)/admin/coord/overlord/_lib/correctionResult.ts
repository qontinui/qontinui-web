/**
 * What the page says after you answered: which of the two halves, the verdict in
 * the record and the comment for the next runs, coord has now, and which one has
 * to be sent again.
 */

import type { WriteResult } from "../_rules/_lib/documentWrites";
import type { VerdictResult } from "./verdictWrite";

export type Half = "verdict" | "comment";

/**
 * `agree`: "Right". `settle`: "Settled", where nobody had asked you. `correct`:
 * "Wrong". `take_back`: what you said counts no more.
 */
export type Act = "agree" | "settle" | "correct" | "take_back";

export interface Halves {
  /** Null: nothing of this half was sent. */
  verdict: VerdictResult | null;
  comment: WriteResult | null;
}

export interface Trouble {
  half: Half;
  message: string;
  /** What sending it once more does; null: that cannot help. */
  again: string | null;
}

export const PROMISE =
  "From the next run on, every run is told to decide such cases the way you say here.";

/** What coord has now; null when nothing of it arrived. */
export function doneWords(act: Act, halves: Halves): string | null {
  const verdict = halves.verdict?.state === "stored";
  const comment = halves.comment?.ok === true;
  if (!verdict && !comment) return null;
  switch (act) {
    case "agree":
      return "Stored: you agreed.";
    case "settle":
      return "Stored: it no longer waits for you.";
    case "correct":
      if (!comment) return "Your answer is stored with the decision.";
      return verdict || halves.verdict === null
        ? `Stored. ${PROMISE}`
        : "Your comment is stored. The next run reads it.";
    case "take_back":
      return [
        "Taken back.",
        comment && "No run reads your comment any more.",
        halves.verdict?.state === "stored" &&
          halves.verdict.wordsKept &&
          "The record only adds, so it now says that you took it back.",
      ]
        .filter(Boolean)
        .join(" ");
  }
}

const SAYS_AGREED =
  "so the record says that you agreed. Words of an earlier answer, if there were any, are still with the decision.";
const WORDS_STAYED: Record<Exclude<Act, "correct">, string> = {
  agree: "Coord kept the words of the earlier answer with the decision.",
  settle: `Coord could not note that you settled it, ${SAYS_AGREED}`,
  take_back: `Coord could not note that you took it back, ${SAYS_AGREED}`,
};

function verdictTrouble(act: Act, halves: Halves): Trouble | null {
  const { verdict, comment } = halves;
  const back = act === "take_back";
  const trouble = (message: string): Trouble => ({
    half: "verdict",
    message,
    again: back
      ? "Records once more that you took it back."
      : "Sends your answer once more.",
  });
  switch (verdict?.state) {
    case "unknown":
      return trouble(
        back
          ? "No clear answer came back. What you said may still stand in the record."
          : "No clear answer came back. Your answer may have been stored."
      );
    case "refused": {
      // The comment waits for the verdict, so neither was sent.
      if (verdict.overtaken && comment === null) {
        const message = `Nothing was stored: ${verdict.why}`;
        return { half: "verdict", message, again: null };
      }
      const message = back
        ? `What you said was not taken back: ${verdict.why}`
        : `Your answer was not stored: ${verdict.why}`;
      return verdict.overtaken
        ? { half: "verdict", message, again: null }
        : trouble(message);
    }
    case "stored": {
      if (verdict.wordsKept) return null;
      // Coord refuses this every time.
      if (act !== "correct") {
        return { half: "verdict", message: WORDS_STAYED[act], again: null };
      }
      const kept = comment?.ok ? " They are in your comment." : "";
      const message = `Coord did not keep your words with the decision.${kept}`;
      return { half: "verdict", message, again: null };
    }
    case undefined:
      return null;
  }
}

function commentTrouble(act: Act, { comment }: Halves): Trouble | null {
  if (comment === null || comment.ok) return null;
  const unknown = comment.why === "unknown";
  if (act === "take_back") {
    return {
      half: "comment",
      message: unknown
        ? "No clear answer came back. Your comment may still be in force."
        : `Your comment is still in force. ${comment.message}`,
      again: "Takes your comment out of force.",
    };
  }
  return {
    half: "comment",
    message: unknown
      ? "No clear answer came back for your comment. Sending it again makes no second one."
      : `The next run does not know your comment. ${comment.message}`,
    again: "Sends your comment once more.",
  };
}

/** What did not arrive, half by half. Each can be sent again by itself. */
export function troublesOf(act: Act, halves: Halves): Trouble[] {
  return [verdictTrouble(act, halves), commentTrouble(act, halves)].filter(
    (trouble) => trouble !== null
  );
}
