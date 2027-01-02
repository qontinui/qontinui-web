/** What you are doing with a rule: the form or the question that is open. Pure. */

import type { EntryState } from "../../_rules/_lib/ruleModel";
import { isWritten } from "./ruleForm";
import type { RuleForm } from "./ruleForm";

interface Wish {
  wanted: string;
  reason: string;
}

/** "Ask for a change" of a rule that a program carries out or checks. */
export interface AskWork extends Wish {
  doing: "ask";
  /** What the page itself wrote into it. */
  start: Wish;
  /** The form that it goes back to. */
  form: RuleForm | null;
}

export type Work =
  | { doing: "edit"; form: RuleForm }
  | AskWork
  | { doing: "delete" | "reject"; reason: string }
  /** Asks whether a suggested text allows more than today's. */
  | { doing: "accept" };

/** "Ask for a change", with what the page fills in. */
export function askFor(
  wanted = "",
  reason = "",
  form: RuleForm | null = null
): AskWork {
  const wish = { wanted, reason };
  return { doing: "ask", ...wish, start: wish, form };
}

/** Would something that you wrote be lost with this? */
export function isUnsaved(work: Work | null | undefined): boolean {
  switch (work?.doing) {
    case "edit":
      return isWritten(work.form);
    case "ask":
      return (
        work.wanted !== work.start.wanted ||
        work.reason !== work.start.reason ||
        (work.form !== null && isWritten(work.form))
      );
    case "delete":
    case "reject":
      return work.reason.trim() !== "";
    default:
      return false;
  }
}

const POSSIBLE: Record<EntryState, readonly Work["doing"][]> = {
  in_force: ["edit", "ask", "delete"],
  suggested: ["edit", "reject", "accept"],
  deleted: ["edit"],
};

/** Can it be done with an entry that stands like this? It may have moved meanwhile. */
export function fits({ doing }: Work, state: EntryState): boolean {
  return POSSIBLE[state].includes(doing);
}

/** What you wrote where the form for it has no place any more. */
export function leftOver(work: Work): string {
  const wanted = work.doing === "ask" ? work.wanted : "";
  const reason = "reason" in work ? work.reason : "";
  return [wanted, reason].filter((text) => text.trim()).join("\n");
}
