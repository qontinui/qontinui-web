"use client";

import { useState } from "react";
import { Conflict } from "../../_rules/_components/Conflict";
import { questionText } from "../../_rules/_lib/ruleLayout";
import { RULES_DOCUMENT } from "../../_rules/_lib/ruleModel";
import type { Draft, Entry } from "../../_rules/_lib/ruleModel";
import { draftProblems, linesOf } from "../../_rules/_lib/storedText";
import { ActionButton } from "../../_shared/ActionButton";
import { Panel } from "../../_shared/Panel";
import { TextField } from "../../_shared/TextField";
import type { RulesPage } from "../_hooks/useRulesPage";
import { asksIfLooser, formOnTop, wantedText } from "../_lib/ruleForm";
import type { RuleForm } from "../_lib/ruleForm";
import { askFor } from "../_lib/work";
import type { Work } from "../_lib/work";
import { FormHints } from "./FormHints";
import { OutcomeLine } from "./OutcomeLine";
import { QuestionField } from "./QuestionField";
import { StricterQuestion } from "./StricterQuestion";

/** From when on your text counts. */
function counts(from: Entry | null): string {
  if (from?.state === "suggested") {
    return "It stays a suggestion: no run follows it until you say yes to it.";
  }
  return `${
    from?.state === "deleted"
      ? "This rule is deleted. Once you save your text, it is in force again. "
      : ""
  }From the next run on, every run is told to decide such cases the way you say here. What the command says beyond your text, without contradicting it, stays in force.`;
}

/** The form for a rule: a new one, or one that you change. */
export function RuleFormPanel({
  id,
  form,
  page,
  onCancel,
}: {
  /** Where the desk keeps the form. */
  id: string;
  form: RuleForm;
  page: RulesPage;
  onCancel: () => void;
}) {
  const { from, draft, reason } = form;
  const { now, rules, comments, desk } = page;
  const [tried, setTried] = useState(false);
  const [asking, setAsking] = useState(false);
  const problems = tried ? draftProblems(draft) : [];
  const theirs = desk.outcomeOf(id)?.theirs;
  const about = comments.entries.find((c) => c.id === form.comment)?.when;

  const write = (to: Partial<RuleForm>) =>
    desk.work(id, { doing: "edit", form: { ...form, ...to } });
  const change = (to: Partial<Draft>) => write({ draft: { ...draft, ...to } });

  const save = async () => {
    setTried(true);
    if (draftProblems(draft).length > 0) return;
    if (asksIfLooser(form)) setAsking(true);
    else await desk.save(id, form);
  };
  /** Your text on top of the rule as it reads now. Nothing is saved yet. */
  const onTop = (to: Entry, mine: Draft): Work =>
    to.reach === "program"
      ? { ...askFor(), wanted: wantedText(mine, to), reason }
      : { doing: "edit", form: formOnTop(to, mine, reason) };

  if (from && theirs) {
    return (
      <>
        <OutcomeLine id={id} page={page} />
        <Conflict
          document={RULES_DOCUMENT}
          opened={from}
          theirs={theirs}
          yours={draft}
          names={(slug) => questionText(slug, rules.layout)}
          now={now}
          busy={desk.busy}
          onGoOn={(mine) => desk.work(id, onTop(theirs, mine))}
          onKeep={onCancel}
        />
      </>
    );
  }
  if (from && asking) {
    return (
      <StricterQuestion
        rule={from}
        busy={desk.busy}
        onStricter={async () => {
          await desk.save(id, form);
          setAsking(false);
        }}
        onLooser={() =>
          desk.work(id, askFor(wantedText(draft, from), reason, form))
        }
        onBack={() => setAsking(false)}
      />
    );
  }
  return (
    <Panel
      heading={from ? "Edit this rule" : "Add a rule"}
      data-testid="overlord-rules-form"
    >
      <TextField
        label="In one sentence, what should it do?"
        hint={
          from
            ? undefined
            : "This sentence is enough. The rest helps in cases that are not clear."
        }
        value={draft.title}
        disabled={desk.busy}
        invalid={problems.length > 0}
        onValue={(title) => change({ title })}
      />
      <TextField
        label="When"
        hint={about && `Your comment was on this case: ${about}`}
        value={draft.when}
        disabled={desk.busy}
        onValue={(when) => change({ when })}
      />
      <TextField
        label="Then"
        value={draft.then}
        disabled={desk.busy}
        onValue={(then) => change({ then })}
      />
      <TextField
        label="Except"
        hint="One exception on each line."
        value={draft.except.join("\n")}
        disabled={desk.busy}
        onValue={(except) => change({ except: linesOf(except) })}
      />
      <TextField
        label="Why"
        value={draft.why}
        disabled={desk.busy}
        onValue={(why) => change({ why })}
      />
      <QuestionField
        question={draft.question}
        layout={rules.layout}
        disabled={desk.busy}
        onQuestion={(question) => change({ question })}
      />
      {from && (
        <TextField
          label="Why do you change it? (optional)"
          value={reason}
          disabled={desk.busy}
          onValue={(why) => write({ reason: why })}
        />
      )}
      <FormHints form={form} page={page} />
      <p className="max-w-prose">{counts(from)}</p>
      {problems.length > 0 && (
        <p role="alert" className="font-medium">
          {problems.join(" ")}
        </p>
      )}
      <OutcomeLine id={id} page={page} />
      <div className="flex flex-wrap items-center gap-2">
        <ActionButton
          id="overlord-rules-save"
          label="Save"
          does={from ? "Writes the text into the rule." : "Adds the rule."}
          effect="write"
          variant="default"
          disabled={desk.busy}
          onPress={save}
        />
        <ActionButton
          id="overlord-rules-cancel"
          label="Cancel"
          does="Closes the form and saves nothing."
          effect="read"
          variant="ghost"
          disabled={desk.busy}
          onPress={onCancel}
        />
      </div>
    </Panel>
  );
}
