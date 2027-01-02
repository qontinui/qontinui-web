"use client";

import { useState } from "react";
import { dateInWords } from "../../_rules/_lib/dates";
import type { Entry } from "../../_rules/_lib/ruleModel";
import { ActionButton } from "../../_shared/ActionButton";
import { Panel } from "../../_shared/Panel";
import { TextField } from "../../_shared/TextField";
import type { RulesPage } from "../_hooks/useRulesPage";
import type { AskWork } from "../_lib/work";
import { OutcomeLine } from "./OutcomeLine";

/** "Ask for a change" of a rule that a program carries out or checks. */
export function AskPanel({
  rule,
  work,
  page,
}: {
  rule: Entry;
  work: AskWork;
  page: RulesPage;
}) {
  const { now, desk } = page;
  const { wanted, reason, form } = work;
  const [tried, setTried] = useState(false);
  const missing = tried && wanted.trim() === "";
  // While this request is being sent, the rule already holds it.
  const earlier = desk.asking === rule.id ? null : rule.request;
  return (
    <Panel heading="Ask for a change" data-testid="overlord-rules-ask-form">
      <p className="max-w-prose">
        Today&apos;s rule stays in force. A session starts on one of your
        computers, changes the program and then this rule.
      </p>
      {earlier && (
        <p className="max-w-prose break-words">
          You asked for another change on{" "}
          {dateInWords(earlier.date, new Date(now))}: “{earlier.text}” This
          request takes its place.
          {earlier.session &&
            " The session that took it goes on until you stop it."}
        </p>
      )}
      <TextField
        label="What should it do instead?"
        value={wanted}
        disabled={desk.busy}
        invalid={missing}
        onValue={(text) => desk.work(rule.id, { ...work, wanted: text })}
      />
      <TextField
        label="Why? (optional)"
        value={reason}
        disabled={desk.busy}
        onValue={(text) => desk.work(rule.id, { ...work, reason: text })}
      />
      {missing && (
        <p role="alert" className="font-medium">
          Write what it should do instead.
        </p>
      )}
      <OutcomeLine id={rule.id} page={page} />
      <div className="flex flex-wrap items-center gap-2">
        <ActionButton
          id="overlord-rules-ask-send"
          label="Ask for it"
          sending="Asking…"
          does="Keeps your request with the rule, and starts a session that changes the program."
          effect="write"
          variant="default"
          disabled={desk.busy}
          onPress={async () => {
            setTried(true);
            if (wanted.trim()) await desk.ask(rule, wanted, reason);
          }}
        />
        <ActionButton
          id="overlord-rules-ask-cancel"
          label="Cancel"
          does={
            form
              ? "Goes back to the form and asks for nothing."
              : "Closes this and asks for nothing."
          }
          effect="read"
          variant="ghost"
          disabled={desk.busy}
          onPress={() => desk.work(rule.id, form && { doing: "edit", form })}
        />
      </div>
    </Panel>
  );
}
