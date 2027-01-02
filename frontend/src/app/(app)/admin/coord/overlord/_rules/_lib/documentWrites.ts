/** Every change to the overlord's two documents that a page offers. No React. */

import { isWriteFailureUnknown } from "@/components/admin/coord/writeOutcome";
import { spawnAgent } from "@/lib/api/operations/agents";
import type { ProjectPin } from "@/services/http-client";
import type {
  ClauseCreate,
  ClauseUpdate,
} from "../../../prompt-documents/types";
import { NO_CONNECTION } from "../../_shared/readFailure";
import {
  requestUpdate,
  RESTORED,
  stateUpdate,
  updateFor,
  withWords,
} from "./entryUpdates";
import type { Note } from "./entryUpdates";
import { changedMeanwhile, entryWrites, refused, SAVED } from "./entryWrite";
import type { Failure, WriteResult, WritingPage } from "./entryWrite";
import { requestSpawnBody, spawnFailure } from "./requestPrompt";
import { sameRow } from "./ruleCompare";
import { BY_OPERATOR, draftOf } from "./ruleModel";
import type { Draft, Entry, EntryState, Request, Words } from "./ruleModel";
import { oneLine } from "./storedText";
import {
  acceptedText,
  replacedBy,
  takeOver,
  wentIntoRule,
} from "./suggestions";

export type { WriteResult } from "./entryWrite";

/**
 * Each write is made in the project in which it was started, also when the page
 * turns to another one meanwhile.
 */
export interface DocumentWrites {
  /**
   * Adds an entry, under another id when its own is taken. Repeating it after
   * `unknown` makes no second one. `instead`: the entry, added meanwhile, beside
   * which this one may not stand.
   */
  create: (
    clause: ClauseCreate,
    instead?: (entries: readonly Entry[]) => Entry | null
  ) => Promise<WriteResult>;
  /**
   * A deleted entry is put back in force by it. A rule that a program alone carries
   * out is refused: no text reaches it. `words`: what you say about it.
   */
  change: (
    entry: Entry,
    draft: Draft,
    reason: string,
    words?: Words
  ) => Promise<WriteResult>;
  setState: (
    entry: Entry,
    status: "active" | "proposed" | "retired",
    reason: string,
    words?: Words
  ) => Promise<WriteResult>;
  /**
   * Writes the suggested text into the rule it replaces (or puts the suggestion
   * itself in force), then retires the suggestion. `entry` and `now` are the
   * rule. Without a reason it says whose idea it was, with the reason given then.
   */
  accept: (suggestion: Entry, reason: string) => Promise<WriteResult>;
  /**
   * Takes an accepted suggestion back. `now` is the rule as it stands, `before`
   * its text before; where the suggestion itself was put in force, both are the
   * suggestion. `suggestion` as it was before, or as it is listed now.
   */
  undoAccept: (
    now: Entry,
    before: Entry,
    suggestion: Entry
  ) => Promise<WriteResult>;
  /**
   * Stores the request in the rule, starts a session for it, and notes the
   * session. `refused` leaves the request on the rule, without a session: to
   * try again, ask with the text of that request and no reason.
   */
  ask: (rule: Entry, text: string, reason: string) => Promise<WriteResult>;
  withdrawRequest: (rule: Entry) => Promise<WriteResult>;
}

const NO_PROJECT =
  "Nothing was saved: the project of this page changed, or it is not known. Reload the page.";
const REPLACED = "Replaced. The next run reads the new text.";
const BY_PROGRAM =
  "Nothing was saved: a program carries this rule out, and a new text does not reach it. Ask for a change instead.";

const SAVED_AS: Record<EntryState, string> = {
  in_force: SAVED,
  suggested: "Saved. It is still a suggestion: no run follows it.",
  deleted: "Saved, and in force again. The next run reads it.",
};

const OF_STATE = {
  active: "In force. The next run reads it.",
  proposed: "It is a suggestion now. No run follows it.",
  retired: "Deleted. No run follows it from now on. You can restore it.",
} as const;

export function documentWrites(page: WritingPage): DocumentWrites {
  const { readAgain, rewrite, rewriteIn, create } = entryWrites(page);
  const note = (reason: string): Note => ({
    date: page.today(),
    by: BY_OPERATOR,
    reason: reason.trim(),
  });
  const shownNow = (id: string) =>
    page.shown().find((e) => e.id === id) ?? null;

  /** Takes the project once: every read and every request of `write` is made in it. */
  async function inProject(
    entry: Entry | null,
    write: (pin: ProjectPin) => Promise<WriteResult>
  ): Promise<WriteResult> {
    const pin = page.pinForSend();
    return pin === null ? refused(NO_PROJECT, entry) : write(pin);
  }

  function textOf(
    now: Entry,
    draft: Draft,
    reason: string,
    added: Words | undefined
  ): ClauseUpdate {
    const words = withWords(now.words, added ? [added] : []);
    const text = updateFor(now, draft, note(reason), words);
    return now.state === "deleted"
      ? { ...stateUpdate(now, "active", note(reason), words), ...text }
      : text;
  }

  async function accept(
    pin: ProjectPin,
    suggestion: Entry,
    reason: string
  ): Promise<WriteResult> {
    const seen = replacedBy(suggestion, page.shown());
    const read = await readAgain(pin, suggestion);
    if (!read.ok) return read;
    const entries = read.document?.entries ?? [];
    const standing = (id: string) => entries.find((e) => e.id === id) ?? null;
    const { changed } = suggestion;
    const idea = changed && changed.by !== BY_OPERATOR ? changed.text : "";
    const why = note(
      reason ||
        (idea
          ? `accepted a suggestion, made because: ${idea}`
          : "accepted a suggestion")
    );
    const today = replacedBy(suggestion, entries);
    if (seen === null && today === null) {
      return rewriteIn(
        pin,
        read.document,
        suggestion,
        (now) => stateUpdate(now, "active", why),
        { done: OF_STATE.active }
      );
    }
    const what = "today's rule";
    if (seen === null || today === null) {
      const rule = today ?? (seen && standing(seen.id));
      return changedMeanwhile(seen, rule, what);
    }
    if (today.reach === "program") return refused(BY_PROGRAM, today);
    const listed = standing(suggestion.id);
    const done = listed !== null && wentIntoRule(listed);
    if (
      listed === null ||
      (!done && !sameRow(listed.clause, suggestion.clause))
    ) {
      return changedMeanwhile(suggestion, listed);
    }
    const replaced = await rewriteIn(
      pin,
      read.document,
      seen,
      (now) => {
        const text = acceptedText(now, suggestion);
        return updateFor(now, text, why, text.words);
      },
      { done: REPLACED, what }
    );
    if (!replaced.ok) return replaced;
    const retired = await rewrite(
      pin,
      listed,
      (now) => stateUpdate(now, "retired", note(takeOver(today.id))),
      { done: REPLACED }
    );
    if (retired.ok) return replaced;
    const still =
      retired.why === "unknown"
        ? "Its suggestion may still be listed: then open it"
        : "Its suggestion is still listed: open it";
    return {
      ...replaced,
      message: `The rule is replaced, and the next run reads the new text. ${still} under “Suggested” and press “Take it off the list”.`,
    };
  }

  async function undoAccept(
    pin: ProjectPin,
    now: Entry,
    before: Entry,
    suggestion: Entry
  ): Promise<WriteResult> {
    /** Who suggested it, and why, stands in its earlier lines. */
    const suggestAgain = (taken: Entry) =>
      rewrite(
        pin,
        taken,
        (row) =>
          suggestion.state === "suggested"
            ? { status: "proposed", bounds: suggestion.clause.bounds }
            : stateUpdate(row, "proposed", note(RESTORED)),
        { done: "It is a suggestion again. No run follows it." }
      );
    if (now.id === suggestion.id) return suggestAgain(now);
    const taken = shownNow(suggestion.id) ?? suggestion;
    const undone = await rewrite(
      pin,
      now,
      (rule) =>
        updateFor(
          rule,
          draftOf(before),
          note("back to the text before the suggestion"),
          before.words
        ),
      { done: "The text before is back. The next run reads it." }
    );
    if (!undone.ok) return undone;
    const listed = await suggestAgain(taken);
    const message = listed.ok
      ? "The suggestion waits for your yes or no again."
      : listed.why === "unknown"
        ? "The suggestion may wait for your yes or no again: look under “Suggested”."
        : "The suggestion could not be put back on the list: it still stands under “Deleted”.";
    return { ...undone, message: `${undone.message} ${message}` };
  }

  async function ask(
    pin: ProjectPin,
    rule: Entry,
    wanted: string,
    reason: string
  ): Promise<WriteResult> {
    const text = oneLine(reason ? `${wanted} Why: ${reason}` : wanted);
    const earlier = rule.request?.text === text ? rule.request : null;
    const request: Request = {
      date: earlier?.date ?? page.today(),
      session: null,
      text,
    };
    const stored = await rewrite(
      pin,
      rule,
      (now) => requestUpdate(now, request),
      { done: "Your request is kept with the rule." }
    );
    if (!stored.ok) return stored;
    const kept = stored.entry ?? { ...rule, request };
    const failed = (why: "refused" | "unknown", because: string): Failure => ({
      ok: false,
      why,
      message:
        why === "refused"
          ? `Your request is kept with the rule, and no session has taken it. ${because}`
          : `Your request is kept with the rule. ${because} A session may have started: look at the sessions before you try again.`,
      now: kept,
    });

    let session: string | null;
    try {
      const answer = await spawnAgent(
        requestSpawnBody(kept, wanted, reason),
        pin
      );
      if (!answer.ok) {
        const failure = spawnFailure(answer.status, await answer.text());
        return failed(failure.unknown ? "unknown" : "refused", failure.why);
      }
      const started = (await answer.json()) as { agent_id?: string };
      session = started.agent_id ?? null;
    } catch (err) {
      return isWriteFailureUnknown(err)
        ? failed("unknown", "No clear answer came back.")
        : failed("refused", NO_CONNECTION);
    }
    const message =
      "A session has started. It changes the program, and then this rule.";
    const noted =
      session === null
        ? null
        : await rewrite(
            pin,
            kept,
            (now) => requestUpdate(now, { ...request, session }),
            { done: message }
          );
    return noted?.ok
      ? { ...noted, message }
      : {
          ok: true,
          entry: kept,
          message: `${message} Its number could not be noted here.`,
        };
  }

  return {
    create: (clause, instead) =>
      inProject(null, (pin) => create(pin, clause, instead)),
    change: (entry, draft, reason, words) =>
      inProject(entry, async (pin) =>
        entry.reach === "program"
          ? refused(BY_PROGRAM, entry)
          : rewrite(pin, entry, (now) => textOf(now, draft, reason, words), {
              done: SAVED_AS[entry.state],
              already: "It already reads like this.",
            })
      ),
    setState: (entry, status, reason, words) =>
      inProject(entry, (pin) =>
        rewrite(
          pin,
          entry,
          (now) =>
            stateUpdate(
              now,
              status,
              note(reason),
              withWords(now.words, words ? [words] : [])
            ),
          { done: OF_STATE[status] }
        )
      ),
    accept: (suggestion, reason) =>
      inProject(suggestion, (pin) => accept(pin, suggestion, reason)),
    undoAccept: (now, before, suggestion) =>
      inProject(now, (pin) => undoAccept(pin, now, before, suggestion)),
    ask: (rule, text, reason) =>
      inProject(rule, (pin) => ask(pin, rule, text, reason)),
    withdrawRequest: (rule) =>
      inProject(rule, (pin) =>
        rewrite(pin, rule, (now) => requestUpdate(now, null), {
          done: rule.request?.session
            ? "The request is withdrawn. Its session goes on until you stop it."
            : "The request is withdrawn.",
        })
      ),
  };
}
