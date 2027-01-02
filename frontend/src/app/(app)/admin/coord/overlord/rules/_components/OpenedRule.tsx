"use client";

import { EntryText } from "../../_rules/_components/EntryText";
import { usedSentence } from "../../_rules/_lib/entryUse";
import { RULES_DOCUMENT } from "../../_rules/_lib/ruleModel";
import type { Entry } from "../../_rules/_lib/ruleModel";
import { ActionButton } from "../../_shared/ActionButton";
import type { RulesPage } from "../_hooks/useRulesPage";
import { commentsOn } from "../_lib/commentsOn";
import { editForm } from "../_lib/ruleForm";
import { carriedOut } from "../_lib/ruleWords";
import { inWhatWasRead } from "../_lib/stateLine";
import { askFor } from "../_lib/work";
import { AskPanel } from "./AskPanel";
import { CommentLinks } from "./CommentLinks";
import { DeleteQuestion } from "./DeleteQuestion";
import { IfChangeable } from "./IfChangeable";
import { LastChange } from "./LastChange";
import type { Opened } from "./OpenedEntry";
import { OutcomeLine } from "./OutcomeLine";
import { OverruledBy } from "./OverruledBy";
import { RequestNote } from "./RequestNote";

/** "Edit" and "Delete", or for a rule that only a program carries out "Ask". */
function Actions({ rule, page: { desk } }: { rule: Entry; page: RulesPage }) {
  const { begin, busy } = desk;
  const byProgram = rule.reach === "program";
  // What you asked for and took back can be asked for again, in other words.
  const withdrawn = desk.outcomeOf(rule.id)?.withdrawn;
  return (
    <div className="flex flex-wrap items-center gap-2 empty:hidden">
      {!byProgram && (
        <>
          <ActionButton
            id="overlord-rules-edit"
            label="Edit"
            does="Opens the form with the text of this rule."
            effect="read"
            disabled={busy}
            onPress={() =>
              begin(rule.id, { doing: "edit", form: editForm(rule) })
            }
          />
          <ActionButton
            id="overlord-rules-delete"
            label="Delete"
            does="Shows what decides such a case without this rule, and asks before it deletes."
            effect="read"
            disabled={busy}
            onPress={() => begin(rule.id, { doing: "delete", reason: "" })}
          />
        </>
      )}
      {rule.request === null && (byProgram || withdrawn) && (
        <ActionButton
          id="overlord-rules-ask"
          label="Ask for a change"
          does="Opens the form in which you say what the program should do instead."
          effect="read"
          disabled={busy}
          onPress={() => begin(rule.id, askFor(withdrawn?.text))}
        />
      )}
    </div>
  );
}

/** Everything about one rule in force, and what you can do with it. */
export function OpenedRule({ entry: rule, work, next, page }: Opened) {
  const { now, comments, use, notRead } = page;
  const counted = commentsOn(rule, comments.entries);
  const overruled = page.overruled.find((o) => o.rule === rule.id);
  const comment = comments.entries.find((c) => c.id === overruled?.comment);
  return (
    <>
      {overruled && comment ? (
        <OverruledBy
          rule={rule}
          comment={comment}
          overruled={overruled}
          now={now}
        />
      ) : (
        <EntryText document={RULES_DOCUMENT} entry={rule} />
      )}
      <div className="max-w-prose space-y-1">
        <p>{carriedOut(rule)}</p>
        {use.activity && notRead.ids.has(rule.id) && (
          <p>
            Not in use yet: no run has read it like this
            {inWhatWasRead(use.activity)}.
          </p>
        )}
        <p>{usedSentence("rule", rule.id, use.activity, use.failed)}</p>
      </div>
      {work?.doing === "delete" ? (
        <DeleteQuestion
          rule={rule}
          comments={counted}
          reason={work.reason}
          page={page}
        />
      ) : (
        <>
          <CommentLinks
            says="Your comments on such cases count more than this rule:"
            comments={counted}
            view={comments}
          />
          {work?.doing === "ask" ? (
            <AskPanel rule={rule} work={work} page={page} />
          ) : (
            <>
              <LastChange rule={rule} page={page} />
              <IfChangeable
                entry={rule}
                otherwise={<RequestNote rule={rule} page={page} />}
              >
                <div
                  ref={next}
                  tabIndex={-1}
                  className="space-y-3 outline-none"
                >
                  <OutcomeLine id={rule.id} page={page} />
                  <RequestNote rule={rule} page={page} changeable />
                  <Actions rule={rule} page={page} />
                </div>
              </IfChangeable>
            </>
          )}
        </>
      )}
    </>
  );
}
