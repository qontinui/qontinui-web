"use client";

import type { ReactNode } from "react";
import { nearlySame } from "../../_rules/_lib/ruleCompare";
import { limitsFor } from "../../_rules/_lib/ruleLayout";
import type { RulesPage } from "../_hooks/useRulesPage";
import { commentsLike, commentsOn } from "../_lib/commentsOn";
import { onlySentenceChanged, reshaped } from "../_lib/ruleForm";
import type { RuleForm } from "../_lib/ruleForm";
import { carriedOut } from "../_lib/ruleWords";
import { CommentLinks } from "./CommentLinks";
import { EntryLinks } from "./EntryLinks";

function Hint({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-1">
      <h4 className="font-semibold text-foreground">{title}</h4>
      {children}
    </section>
  );
}

/** What to know before the form is sent: only what applies to what is written. */
export function FormHints({ form, page }: { form: RuleForm; page: RulesPage }) {
  const { from, draft } = form;
  const { rules, comments, open } = page;
  const otherwise = reshaped(draft);
  const text = `${draft.title} ${draft.when} ${draft.then}`;
  const similar = nearlySame(text, rules.entries, from?.id);
  const limits = limitsFor(draft.question, rules.layout);
  return (
    <div className="max-w-prose space-y-3 text-xs text-muted-foreground">
      {otherwise.length > 0 && (
        <Hint title="It will be stored like this">
          {otherwise.map(({ label, text }) => (
            <p key={label} className="break-words whitespace-pre-line">
              {label}: {text || "nothing"}
            </p>
          ))}
        </Hint>
      )}
      {onlySentenceChanged(form) && (
        <Hint title="“When” and “Then” say what they said before">
          <p>Check that they still fit your new sentence.</p>
        </Hint>
      )}
      {from?.reach === "tighter_only" && (
        <Hint title="A program also checks this rule">
          <p>{carriedOut(from)}</p>
        </Hint>
      )}
      {limits.length > 0 && (
        <Hint title="These hold whatever you write here">
          <ul className="list-disc space-y-0.5 pl-4">
            {limits.map(({ text }) => (
              <li key={text}>{text}</li>
            ))}
          </ul>
        </Hint>
      )}
      {similar.length > 0 && (
        <Hint title="Rules with similar words:">
          <EntryLinks entries={similar} onOpen={open} />
        </Hint>
      )}
      <CommentLinks
        says="Your comments on such cases count more than the rule:"
        comments={
          from
            ? commentsOn(from, comments.entries)
            : commentsLike(text, comments.entries)
        }
        view={comments}
      />
      <p>Where no rule fits, the run decides by its own judgement.</p>
    </div>
  );
}
