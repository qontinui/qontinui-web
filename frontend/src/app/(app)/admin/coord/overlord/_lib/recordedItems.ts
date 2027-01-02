/** The work that a run wrote down, and how each item stood, as the ledger holds it. */

import type {
  ActivityAnswer,
  FollowUpResult,
} from "@/lib/api/operations/overlordActivity";
import { str } from "../flow/_lib/overlordFlowStatus";
import { fieldsOf, firstText } from "./recordFields";

export interface RecordedItem {
  text: string;
  /** As the run wrote it; null: it wrote none. */
  state: string | null;
  /** How the overlord knows, or what it did. */
  proof: string | null;
  proofReadAt: string | null;
}

/** A list of items. Some runs wrote one item without a list, some only sentences. */
export function itemsOf(value: unknown): RecordedItem[] {
  const entries = Array.isArray(value) ? value : [value];
  return entries.flatMap((entry) => {
    const fields = fieldsOf(entry);
    const item = str(fields.item);
    const did = str(entry) ?? str(fields.did);
    const text = item ?? did;
    if (text === null) return [];
    const state = str(fields.state) ?? str(fields.state_after);
    const read = fieldsOf(fields.proof);
    const proof =
      firstText(fields, ["basis", "proof"]) ??
      (item && did) ??
      str(read.verdict);
    return {
      text,
      state,
      // Many runs wrote only the state again.
      proof: proof === state ? null : proof,
      proofReadAt: str(read.read_at),
    };
  });
}

const STATE_WORDS: Record<string, string> = {
  landed: "done",
  watched: "handed on",
  recorded: "only written down",
  owed: "still to do",
  reserved: "waits for you",
  unproven: "could not be proved",
};

/** A state this page does not know stays as it is written. */
export function stateWords(state: string): string {
  return STATE_WORDS[state] ?? state.replace(/_/g, " ");
}

/** `noted`: nobody has done it, but it is written down somewhere. */
type Standing = "open" | "noted" | "done" | "handed_on";

/** The words of older runs, too. The first that fits counts. */
const STANDINGS: [RegExp, Standing][] = [
  [/unproven/, "open"],
  [/handed|^(?:watched|gated|in[-_]train|carried|released)/, "handed_on"],
  [/^(?:recorded|surfaced)/, "noted"],
  [
    /^(?:landed|done|closed|moot|withdrawn|retired|repaired|submitted|not_owed|dead remnant)/,
    "done",
  ],
  [/^(?:reserved|owed|open|not|draft)/, "open"],
];

export function standingOf({ state }: RecordedItem): Standing | null {
  const words = state?.toLowerCase() ?? "";
  return STANDINGS.find(([known]) => known.test(words))?.[1] ?? null;
}

/** What became of a follow-up. The server reads its lines the same way. */
export function followUpResult(
  answer: ActivityAnswer | null,
  items: readonly RecordedItem[],
  /** The record says that somebody else has the work now. */
  handedOn: boolean
): FollowUpResult {
  const found = items.map(standingOf);
  if (answer === "U") return "unreadable";
  if (answer === "E" && !found.includes("open")) return "already_done";
  if (found.includes("open") || found.includes("noted")) return "open";
  if (found.includes("done")) return "done";
  return found.includes("handed_on") || handedOn ? "handed_on" : "not_recorded";
}
