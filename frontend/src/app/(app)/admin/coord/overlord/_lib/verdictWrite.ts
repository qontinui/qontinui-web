/** What became of a verdict that was sent to coord's ledger. */

import { httpBodyOf, httpStatusOf } from "@/components/admin/coord/httpStatus";
import { isWriteFailureUnknown } from "@/components/admin/coord/writeOutcome";
import type { ActivityVerdict } from "@/lib/api/operations/overlordActivity";
import { str } from "../flow/_lib/overlordFlowStatus";
import { readFailure } from "../_shared/readFailure";
import { fieldsOf, type Fields } from "./recordFields";

/** Another verdict was given meanwhile, or the one you saw is gone (null). */
export interface Overtaken {
  verdict: Omit<ActivityVerdict, "agreed" | "at"> | null;
  at: string | null;
}

export type VerdictResult =
  | {
      state: "stored";
      /** The time coord wrote it down; null when the answer does not say. */
      at: string | null;
      /** False: coord kept the verdict, and the words that stood there before. */
      wordsKept: boolean;
    }
  /** `why` goes on after a colon. */
  | { state: "refused"; why: string; overtaken?: Overtaken }
  /** No clear answer: it may have been stored. */
  | { state: "unknown" };

/** Only what the answer says counts: silence about the words is not "kept". */
function stored(answer: Fields, withWords: boolean): VerdictResult {
  return {
    state: "stored",
    at: str(answer.recorded_at) ?? str(answer.observed_at),
    wordsKept: withWords
      ? answer.note_stored === true
      : answer.note_stored !== false,
  };
}

export function verdictStored(
  answer: unknown,
  withWords: boolean
): VerdictResult {
  return stored(fieldsOf(answer), withWords);
}

/** The route's own words about a failure, plain or wrapped by the server. */
function routeDetail(err: unknown): Fields {
  try {
    const body = fieldsOf(JSON.parse(httpBodyOf(err) ?? ""));
    return { ...body, ...fieldsOf(body.detail) };
  } catch {
    return {};
  }
}

/** With the words of the other answer: the open form hides where they stand. */
function overtakenBy(verdict: Overtaken["verdict"]): string {
  const comment = verdict?.comment;
  const words = comment ? ` Its comment: “${comment}”` : " Look at it.";
  return `another answer was given on this decision meanwhile.${words} Answer again if yours still holds.`;
}

const REASONS: Record<string, string> = {
  intervention_not_found: "coord does not hold this decision any more.",
  coord_unreachable: "coord could not be reached.",
  coord_sign_in_failed: "this server could not sign in to coord.",
  coord_integration_disabled: "this server cannot write to coord.",
};

export function verdictFailed(err: unknown, withWords: boolean): VerdictResult {
  const detail = routeDetail(err);
  if (detail.write_landed === true) return stored(detail, withWords);

  const status = httpStatusOf(err);
  const said = str(detail.error);
  if (said === "verdict_changed") {
    const verdict = (detail.verdict ?? null) as Overtaken["verdict"];
    const overtaken = { verdict, at: str(detail.recorded_at) };
    return { state: "refused", why: overtakenBy(verdict), overtaken };
  }
  const open =
    detail.write_may_have_landed === true ||
    (status === null
      ? isWriteFailureUnknown(err)
      : status >= 500 && said === null);
  if (open) return { state: "unknown" };
  const why =
    REASONS[said ?? ""] ??
    (status === 403
      ? "only an administrator of this project can do this."
      : readFailure(err).error);
  return { state: "refused", why };
}
