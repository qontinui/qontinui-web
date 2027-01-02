"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { ClosedLine } from "../../_components/ClosedLine";
import { PROMISE } from "../../_lib/correctionResult";
import { Conflict } from "../../_rules/_components/Conflict";
import { dateInWords } from "../../_rules/_lib/dates";
import {
  COMMENTS_DOCUMENT,
  type CommentKind,
  type Draft,
  type Entry,
} from "../../_rules/_lib/ruleModel";
import { ActionButton } from "../../_shared/ActionButton";
import { ACTIVITY_PAGE, LINK } from "../../_shared/links";
import { Panel } from "../../_shared/Panel";
import { TextField } from "../../_shared/TextField";
import type { TrainingPage } from "../_hooks/useTrainingPage";
import { ruleName } from "../_lib/commentFacts";
import {
  KIND_CHOICES,
  labelOf,
  NEW,
  problemOf,
  type FormField,
  type FormText,
} from "../_lib/commentForm";
import { RulePicker } from "./RulePicker";
import { WhatCounts } from "./WhatCounts";

const WORD_FOR_WORD = "Kept word for word, on one line.";

/** What to know before you write into the field for your words. */
function wordsHint(from: Entry | null): string {
  if (from === null) return WORD_FOR_WORD;
  return from.words.length > 0
    ? "Your earlier words stay. Add what is right now; the newest counts."
    : `${WORD_FOR_WORD} Until now the comment has none of yours. Once you save a change, it counts as your word.`;
}

/** What the overlord should do: a new comment, or one that you change. */
export function CommentForm({
  form,
  page,
}: {
  form: FormText;
  page: TrainingPage;
}) {
  const { now, comments, rules, writes, writing, send, drop } = page;
  const { from, draft, words } = form;
  const { busy } = comments;
  const id = from?.id ?? NEW;
  const kindLabel = useId();
  const [tried, setTried] = useState(false);
  const [more, setMore] = useState(false);
  const problem = problemOf(form);
  const wrong = tried ? problem?.field : undefined;
  const write = (part: Partial<FormText>) =>
    writing.work(id, { doing: "edit", form: { ...form, ...part } });
  const change = (part: Partial<Draft>) =>
    write({ draft: { ...draft, ...part } });
  const failure =
    writes.outcome?.id === id && !writes.outcome.result.ok
      ? writes.outcome.result
      : null;

  if (from && failure?.why === "changed_meanwhile" && failure.now) {
    const theirs = failure.now;
    return (
      <Conflict
        document={COMMENTS_DOCUMENT}
        opened={from}
        theirs={theirs}
        yours={draft}
        words={words}
        names={(rule) => ruleName(rule, rules.entries)}
        now={now}
        busy={busy}
        onGoOn={(mine) => {
          writes.forget();
          write({ from: theirs, draft: mine });
        }}
        onKeep={() => drop(id)}
      />
    );
  }

  const field = (name: FormField, hint?: string) => (
    <TextField
      label={labelOf(name, form)}
      hint={hint}
      value={name === "words" ? words : draft[name]}
      disabled={busy}
      invalid={wrong === name}
      onValue={(text) =>
        name === "words" ? write({ words: text }) : change({ [name]: text })
      }
    />
  );
  const kept = from?.words.filter(({ text }) => text !== "") ?? [];
  const isGone = from !== null && !comments.entries.some((c) => c.id === id);
  return (
    <Panel
      heading={from ? "Edit this comment" : "Add a comment"}
      data-testid="overlord-training-form"
    >
      {isGone && (
        <p role="status" className="max-w-prose">
          Somebody removed this comment for good. If you save your text, the
          comment is there again, with your earlier words and what it names.
        </p>
      )}
      {from === null ? (
        <p className="max-w-prose text-xs text-muted-foreground">
          A comment on one decision is best given on{" "}
          <Link href={ACTIVITY_PAGE} target="_blank" className={LINK}>
            Activity
          </Link>
          , with “Wrong” beside the decision: then it knows its case.
        </p>
      ) : (
        <>
          {field("title")}
          {field("when")}
          {field("then")}
        </>
      )}
      {kept.length > 0 && (
        <div className="max-w-prose space-y-1">
          <p className="text-sm leading-none font-medium">Your words so far</p>
          {kept.map(({ text, date }) => (
            <blockquote
              key={`${date} ${text}`}
              className="border-l-2 border-border pl-3 break-words text-muted-foreground"
            >
              “{text}”{date && ` (${dateInWords(date, new Date(now))})`}
            </blockquote>
          ))}
        </div>
      )}
      {field("words", wordsHint(from))}
      <div className="space-y-2">
        <p id={kindLabel} className="text-sm leading-none font-medium">
          What kind of comment is it?
        </p>
        <RadioGroup
          aria-labelledby={kindLabel}
          value={draft.kind ?? ""}
          onValueChange={(kind) => change({ kind: kind as CommentKind })}
          disabled={busy}
          className="w-fit gap-x-8 @[36rem]/opened:grid-cols-[auto_auto]"
        >
          {Object.entries(KIND_CHOICES).map(([kind, label]) => (
            <div key={kind} className="flex items-center gap-2">
              <RadioGroupItem id={`${kindLabel}-${kind}`} value={kind} />
              <Label
                htmlFor={`${kindLabel}-${kind}`}
                className="leading-5 font-normal"
              >
                {label}
              </Label>
            </div>
          ))}
        </RadioGroup>
      </div>
      <RulePicker
        rules={rules}
        chosen={draft.rules ?? []}
        disabled={busy}
        onChange={(chosen) => change({ rules: chosen })}
      />
      {from === null && (
        <ClosedLine
          data-testid="overlord-training-say-more"
          label="Say more"
          open={more || (wrong !== undefined && wrong !== "words")}
          onOpenChange={setMore}
        >
          {field(
            "title",
            "If you leave it empty, the list shows the first sentence of your comment."
          )}
          {field("when")}
          {field("then")}
        </ClosedLine>
      )}
      <p className="max-w-prose text-xs text-muted-foreground">{PROMISE}</p>
      <WhatCounts />
      {tried && problem && (
        <p role="alert" className="font-medium">
          {problem.text}
        </p>
      )}
      <p role="status" className="max-w-prose font-medium empty:hidden">
        {failure?.message}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <ActionButton
          id="overlord-training-save"
          label="Save"
          does="Stores the comment. The next run reads it."
          effect="write"
          variant="default"
          disabled={busy}
          onPress={() => {
            setTried(true);
            return problem === null ? send(form) : undefined;
          }}
        />
        <ActionButton
          id="overlord-training-cancel"
          label="Cancel"
          does="Closes the form and saves nothing."
          effect="read"
          variant="ghost"
          disabled={busy}
          onPress={() => drop(id)}
        />
      </div>
    </Panel>
  );
}
