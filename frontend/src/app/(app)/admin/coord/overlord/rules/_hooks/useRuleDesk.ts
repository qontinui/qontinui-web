"use client";

/**
 * What you are doing with the rules, and what became of it. What you wrote for a
 * rule stays while you look at another one, until you send it or drop it.
 */

import { useState } from "react";
import type {
  DocumentView,
  WriteResult,
} from "../../_rules/_hooks/useOverlordDocument";
import { earlierText } from "../../_rules/_lib/changeWords";
import { differing } from "../../_rules/_lib/conflict";
import { dateOf } from "../../_rules/_lib/dates";
import { RESTORED } from "../../_rules/_lib/entryUpdates";
import { sameRow } from "../../_rules/_lib/ruleCompare";
import { draftOf, newRule } from "../../_rules/_lib/ruleModel";
import type { Entry } from "../../_rules/_lib/ruleModel";
import { oneLine } from "../../_rules/_lib/storedText";
import { rejection, replacedBy, takeOver } from "../../_rules/_lib/suggestions";
import { returnsAsSuggestion } from "../_lib/lists";
import { asksIfLooser, formWithText } from "../_lib/ruleForm";
import type { RuleForm } from "../_lib/ruleForm";
import { fits, isUnsaved } from "../_lib/work";
import type { Work } from "../_lib/work";

/** Where the form for a new rule is kept: no rule has this id. */
export const ADDING = "";

/** What "Undo" writes, and over what. */
interface Undo {
  before: Entry;
  saved: Entry;
  /** The suggestion that you accepted: it waits again then. */
  suggestion?: Entry;
}

/** What became of the last thing you did with a rule. */
export interface Outcome {
  /** False: it was not done, or nobody knows whether it was. */
  done: boolean;
  /** Plain sentences, true at the time `at` (ISO 8601). */
  message: string;
  at: string;
  undo?: Undo;
  /** Somebody else changed the rule meanwhile: how it reads now. */
  theirs?: Entry;
  /** The message says what became of a request, so the request itself need not. */
  ofRequest?: true;
  /** The request that you took back, and where its session is. */
  withdrawn?: { text: string; session: string | null };
}

/** An earlier text of a rule: until when it stood, and who changed it since. */
export interface EarlierText {
  text: Entry;
  until: string | null;
  /** Only you, on a page: then no program was changed together with the text. */
  onlyOnPage: boolean;
}

export interface RuleDesk {
  workOn: (id: string) => Work | null;
  /** Goes on with what you are doing with a rule; null drops it. */
  work: (id: string, to: Work | null) => void;
  /** Starts something with a rule, unless what you wrote for it is not saved yet. */
  begin: (id: string, to: Work) => void;
  outcomeOf: (id: string) => Outcome | null;
  /** The ids under which something is written that would be lost with the page. */
  unsaved: string[];
  /** A change is being saved: every button that writes waits, and every field. */
  busy: boolean;
  /** The rule for which a session is being started right now. */
  asking: string | null;
  save: (id: string, form: RuleForm) => Promise<void>;
  undo: (id: string) => Promise<void>;
  putBack: (rule: Entry, earlier: EarlierText) => Promise<void>;
  remove: (rule: Entry, reason: string) => Promise<void>;
  restore: (entry: Entry) => Promise<void>;
  accept: (suggestion: Entry) => Promise<void>;
  /** Ends a suggestion whose text the rule already has. */
  takeOff: (suggestion: Entry) => Promise<void>;
  reject: (suggestion: Entry, reason: string) => Promise<void>;
  ask: (rule: Entry, wanted: string, reason: string) => Promise<void>;
  /** `session`: where the session is that took the request, when it is known. */
  withdraw: (rule: Entry, session: string | null) => Promise<void>;
}

type Said = Omit<Outcome, "at">;

const NOT_READ_BACK =
  " It could not be read back: until the rules are read again, you see it as it was.";

function said(result: WriteResult, message = result.message): Said {
  if (result.ok) {
    const read = result.entry !== null;
    return { done: true, message: read ? message : message + NOT_READ_BACK };
  }
  const { why, now } = result;
  return why === "changed_meanwhile" && now
    ? { done: false, message: result.message, theirs: now }
    : { done: false, message: result.message };
}

/** The same where the page shows the rule itself, and no form in its place. */
function saidBeside(result: WriteResult, message?: string): Said {
  const { theirs, ...rest } = said(result, message);
  return theirs
    ? { ...rest, message: `${rest.message} You see it as it reads now.` }
    : rest;
}

export function useRuleDesk(
  rules: DocumentView,
  comments: DocumentView,
  /** Shows an entry where it stands now. */
  open: (entry: Entry) => void,
  /** Keeps the entry in sight with which you begin something. */
  keep: (id: string) => void
): RuleDesk {
  const [works, setWorks] = useState<Record<string, Work | null>>({});
  const [outcomes, setOutcomes] = useState<Record<string, Outcome | null>>({});
  const [asking, setAsking] = useState<string | null>(null);

  const report = (id: string, what: Said | null) => {
    const at = new Date().toISOString();
    setOutcomes((all) => ({ ...all, [id]: what && { ...what, at } }));
  };
  const work = (id: string, to: Work | null) => {
    setWorks((all) => ({ ...all, [id]: to }));
    report(id, null);
    if (to) keep(id);
  };
  const begin = (id: string, to: Work): boolean => {
    const free = !isUnsaved(works[id]);
    if (free) work(id, to);
    else {
      const message =
        "This is what you began before. Save it or drop it first.";
      report(id, { done: false, message });
    }
    return free;
  };

  /** Puts an entry in force, makes it a suggestion, or deletes it. */
  const setState = async (
    entry: Entry,
    status: "active" | "proposed" | "retired",
    reason: string,
    message?: string
  ): Promise<WriteResult> => {
    report(entry.id, null);
    keep(entry.id);
    const result = await rules.writes.setState(entry, status, reason);
    report(entry.id, saidBeside(result, message));
    return result;
  };
  /** Closes the question about an entry. What is only kept with it stays. */
  const close = ({ id, state }: Entry) =>
    setWorks((all) => {
      const begun = all[id];
      return begun && fits(begun, state) ? { ...all, [id]: null } : all;
    });
  /** The same as the answer to a question, which closes when it is done. */
  const end = async (...[entry, reason, message]: [Entry, string, string?]) => {
    const result = await setState(entry, "retired", reason, message);
    if (result.ok) close(entry);
  };

  /** Writes into your comment that `rule` was made of it. Says so when that failed. */
  const linkComment = async (id: string, rule: Entry): Promise<string> => {
    const comment = comments.entries.find((c) => c.id === id);
    if (!comment) return "";
    const result = await comments.writes.change(
      comment,
      { ...draftOf(comment), rules: [...comment.rules, rule.id] },
      `a rule was made of it: ${rule.title}`
    );
    if (result.ok) return "";
    return result.why === "unknown"
      ? " It is not known whether your comment names this rule."
      : " Your comment does not name this rule yet.";
  };

  const save = async (id: string, form: RuleForm) => {
    const { from, draft, reason, comment, decision } = form;
    report(id, null);
    const taken = new Set(rules.entries.map((e) => e.id));
    const result = await (from
      ? rules.writes.change(from, draft, reason)
      : rules.writes.create(
          newRule(draft, taken, dateOf(new Date()), decision)
        ));
    if (!result.ok) return report(id, said(result));
    const { entry: saved, message } = result;
    if (from === null && saved === null) {
      // A second press finds the rule, and goes on from there.
      const start = { draft, reason };
      work(id, { doing: "edit", form: { ...form, start } });
      const link = comment ? ", and your comment does not name it yet" : "";
      return report(id, {
        done: false,
        message: `Saved, but the rule could not be read back${link}. Press “Save” once more: nothing is written twice.`,
      });
    }
    const trouble = comment && saved ? await linkComment(comment, saved) : "";
    work(id, null);
    const changed =
      from?.state === saved?.state &&
      from &&
      saved &&
      !sameRow(from.clause, saved.clause);
    report(saved?.id ?? id, {
      ...said(result, message + trouble),
      undo: changed ? { before: from, saved } : undefined,
    });
    if (saved && saved.id !== id) open(saved);
  };

  const undo = async (id: string) => {
    const last = outcomes[id]?.undo;
    if (!last) return;
    const { before, saved, suggestion } = last;
    const result = await (suggestion
      ? rules.writes.undoAccept(saved, before, suggestion)
      : rules.writes.change(saved, draftOf(before), "back to the text before"));
    if (!result.ok) {
      const again = result.why !== "changed_meanwhile";
      return report(id, {
        ...saidBeside(result),
        undo: again ? last : undefined,
      });
    }
    const reads =
      saved.state === "in_force"
        ? "The next run reads it."
        : "It is still a suggestion: no run follows it.";
    const message = suggestion
      ? result.message
      : `The text before is back. ${reads}`;
    report(id, said(result, message));
    // A suggestion that was a rule of its own stands in another list again.
    if (result.entry && result.entry.state !== saved.state) open(result.entry);
  };

  /** What you wrote goes on from your own restored rule: nobody else changed it. */
  const goOnFrom = (entry: Entry) =>
    setWorks((all) => {
      const begun = all[entry.id];
      if (begun?.doing !== "edit" || begun.form.from === null) return all;
      const was = draftOf(begun.form.from);
      return differing(was, draftOf(entry)).length > 0
        ? all
        : {
            ...all,
            [entry.id]: { ...begun, form: { ...begun.form, from: entry } },
          };
    });

  return {
    workOn: (id) => works[id] ?? null,
    work,
    begin,
    outcomeOf: (id) => outcomes[id] ?? null,
    unsaved: Object.keys(works).filter((id) => isUnsaved(works[id])),
    busy: rules.busy || comments.busy,
    asking,
    save,
    undo,
    putBack: async (rule, { text, until, onlyOnPage }) => {
      const reason = `put back ${earlierText(until, Date.now())}`;
      const form = formWithText(rule, text, reason, onlyOnPage);
      // The form shows it in any case: it asks what a program has to know, and it
      // keeps the text when the write fails.
      const begun = begin(rule.id, { doing: "edit", form });
      open(rule);
      if (begun && !asksIfLooser(form)) await save(rule.id, form);
    },
    remove: end,
    restore: async (entry) => {
      const status = returnsAsSuggestion(entry, rules.entries)
        ? "proposed"
        : "active";
      const result = await setState(entry, status, RESTORED);
      if (!result.ok || !result.entry) return;
      goOnFrom(result.entry);
      open(result.entry);
    },
    accept: async (suggestion) => {
      report(suggestion.id, null);
      const before = replacedBy(suggestion, rules.entries) ?? suggestion;
      const result = await rules.writes.accept(suggestion, "");
      // Also when it failed: the button that asks it is there again.
      close(suggestion);
      if (!result.ok || !result.entry) {
        return report(suggestion.id, saidBeside(result));
      }
      const saved = result.entry;
      report(saved.id, {
        ...saidBeside(result),
        undo: { before, saved, suggestion },
      });
      open(saved);
    },
    takeOff: (suggestion) =>
      end(
        suggestion,
        takeOver(suggestion.replaces ?? ""),
        "It is off the list. The rule stays as it is."
      ),
    reject: (suggestion, reason) =>
      end(
        suggestion,
        rejection(reason),
        "Rejected. It is kept under “Deleted”, and you can restore it."
      ),
    ask: async (rule, wanted, reason) => {
      report(rule.id, null);
      setAsking(rule.id);
      const result = await rules.writes.ask(rule, wanted, reason);
      setAsking(null);
      const request = (result.ok ? result.entry : result.now)?.request;
      const kept = request?.text.startsWith(oneLine(wanted));
      if (result.ok || kept) close(rule);
      // The rule says itself which session took it, or that a try before kept it.
      const before = !result.ok && result.why === "changed_meanwhile";
      if (kept && (request?.session || before)) return;
      report(rule.id, { ...saidBeside(result), ofRequest: true });
    },
    withdraw: async (rule, session) => {
      report(rule.id, null);
      const result = await rules.writes.withdrawRequest(rule);
      const text = rule.request?.text ?? "";
      report(rule.id, {
        ...saidBeside(result),
        withdrawn: result.ok ? { text, session } : undefined,
      });
    },
  };
}
