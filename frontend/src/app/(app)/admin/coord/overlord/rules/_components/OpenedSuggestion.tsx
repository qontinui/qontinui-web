"use client";

import Link from "next/link";
import { EntryCompare } from "../../_rules/_components/EntryCompare";
import { EntryText } from "../../_rules/_components/EntryText";
import { lastChangeWords } from "../../_rules/_lib/changeWords";
import { questionText } from "../../_rules/_lib/ruleLayout";
import {
  BY_OPERATOR,
  draftOf,
  RULES_DOCUMENT,
} from "../../_rules/_lib/ruleModel";
import type { Entry } from "../../_rules/_lib/ruleModel";
import {
  acceptedText,
  replacedBy,
  takenOver,
} from "../../_rules/_lib/suggestions";
import { ActionButton } from "../../_shared/ActionButton";
import { LINK, pullRequestHref } from "../../_shared/links";
import type { RulesPage } from "../_hooks/useRulesPage";
import { asksIfLooser, formWithText, wantedText } from "../_lib/ruleForm";
import { askFor } from "../_lib/work";
import { IfChangeable } from "./IfChangeable";
import type { Opened } from "./OpenedEntry";
import { OutcomeLine } from "./OutcomeLine";
import { RejectQuestion } from "./RejectQuestion";
import { StricterQuestion } from "./StricterQuestion";

/** What becomes of it when you say yes. */
function afterYes(today: Entry | null): string {
  if (today === null) {
    return "With your yes it is a rule like any other. “Undo” makes it a suggestion again.";
  }
  return today.reach === "program"
    ? "A program carries this rule out, so a new text alone changes nothing. Ask for a change; the suggestion stays on the list until you reject it."
    : "With your yes its text goes into today's rule, and the suggestion stands under “Deleted” as used. “Undo” takes both back.";
}

/** Goes on to "Ask for a change" of the rule, with the suggested text in it. */
function askInstead(
  suggestion: Entry,
  rule: Entry,
  { desk, open }: RulesPage
): void {
  const { changed } = suggestion;
  // Why it reads like this stands in the text; who suggested it may say more.
  const reason = changed && changed.by !== BY_OPERATOR ? changed.text : "";
  desk.begin(rule.id, askFor(wantedText(draftOf(suggestion), rule), reason));
  open(rule);
}

/** Yes, or what stands in its place; and no. */
function Choices({
  suggestion,
  today,
  taken,
  page,
}: {
  suggestion: Entry;
  today: Entry | null;
  taken: boolean;
  page: RulesPage;
}) {
  const { desk } = page;
  const { id } = suggestion;
  if (taken) {
    return (
      <ActionButton
        id="overlord-rules-accept"
        label="Take it off the list"
        does="Ends the suggestion. The rule stays as it is."
        effect="write"
        disabled={desk.busy}
        onPress={() => desk.takeOff(suggestion)}
      />
    );
  }
  const asks =
    today !== null && asksIfLooser(formWithText(today, suggestion, "", false));
  return (
    <div className="flex flex-wrap items-center gap-2">
      {today?.reach === "program" ? (
        <ActionButton
          id="overlord-rules-ask"
          label="Ask for a change"
          does="Opens the form in which you ask for a change of the program that carries the rule out."
          effect="read"
          disabled={desk.busy}
          onPress={() => askInstead(suggestion, today, page)}
        />
      ) : (
        <ActionButton
          id="overlord-rules-accept"
          label={today ? "Replace today's rule" : "Use this rule"}
          does={
            asks
              ? "Asks first whether the new text allows more than today's."
              : today
                ? "Writes the suggested text into today's rule. The next run reads it."
                : "Puts this rule in force. The next run reads it."
          }
          effect={asks ? "read" : "write"}
          variant="default"
          disabled={desk.busy}
          onPress={() =>
            asks ? desk.begin(id, { doing: "accept" }) : desk.accept(suggestion)
          }
        />
      )}
      <ActionButton
        id="overlord-rules-reject"
        label="Reject"
        does="Asks why, and then takes the suggestion off the list."
        effect="read"
        disabled={desk.busy}
        onPress={() => desk.begin(id, { doing: "reject", reason: "" })}
      />
    </div>
  );
}

/** A suggestion beside today's rule, and whether you take it. */
export function OpenedSuggestion({
  entry: suggestion,
  work,
  next,
  page,
}: Opened) {
  const { now, rules, desk } = page;
  const { id, waitsFor } = suggestion;
  const today = replacedBy(suggestion, rules.entries);
  const taken = takenOver(suggestion, rules.entries);
  return (
    <>
      <p className="max-w-prose break-words">
        {lastChangeWords(suggestion, now)}
        {today === null && " It would be a new rule."}
      </p>
      {waitsFor && (
        <p className="max-w-prose break-words">
          Waits for pull request{" "}
          <Link
            href={pullRequestHref(waitsFor)}
            target="_blank"
            className={LINK}
          >
            {waitsFor}
          </Link>
          . Until it has landed, the commands and programs do not work like this
          yet: say yes only then.
        </p>
      )}
      {today ? (
        <EntryCompare
          document={RULES_DOCUMENT}
          before={today}
          now={acceptedText(today, suggestion)}
          names={(slug) => questionText(slug, rules.layout)}
          beforeHeading="Today's rule"
          nowHeading="Suggested"
        />
      ) : (
        <EntryText document={RULES_DOCUMENT} entry={suggestion} />
      )}
      {taken && (
        <p className="max-w-prose">
          The rule already reads like this. Only the suggestion is still listed.
        </p>
      )}
      {work?.doing === "reject" ? (
        <RejectQuestion
          suggestion={suggestion}
          reason={work.reason}
          page={page}
        />
      ) : work?.doing === "accept" && today ? (
        <StricterQuestion
          rule={today}
          busy={desk.busy}
          onStricter={() => desk.accept(suggestion)}
          onLooser={() => {
            desk.work(id, null);
            askInstead(suggestion, today, page);
          }}
          onBack={() => desk.work(id, null)}
        />
      ) : (
        <IfChangeable entry={suggestion}>
          <div ref={next} tabIndex={-1} className="space-y-3 outline-none">
            {!taken && <p className="max-w-prose">{afterYes(today)}</p>}
            <OutcomeLine id={id} page={page} />
            <Choices
              suggestion={suggestion}
              today={today}
              taken={taken}
              page={page}
            />
          </div>
        </IfChangeable>
      )}
    </>
  );
}
