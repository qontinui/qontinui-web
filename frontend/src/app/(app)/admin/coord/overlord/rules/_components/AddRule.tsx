"use client";

import { NotRead } from "../../_components/NotRead";
import { ADDING } from "../_hooks/useRuleDesk";
import type { RulesPage } from "../_hooks/useRulesPage";
import { questionFor } from "../_lib/lists";
import { NEW } from "../_lib/place";
import { newRuleForm } from "../_lib/ruleForm";
import { RuleFormPanel } from "./RuleFormPanel";

/** The form for a new rule, above the rules; filled in when a comment leads here. */
export function AddRule({ page }: { page: RulesPage }) {
  const { rules, comments, place, go, desk } = page;
  const work = desk.workOn(ADDING);
  const wanted = work === null && place.add !== NEW ? place.add : null;
  if (wanted !== null && comments.state === "loading") {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Reading your comment…
      </p>
    );
  }
  const gone =
    wanted !== null &&
    comments.state !== "failed" &&
    !comments.entries.some(({ id }) => id === wanted);
  return (
    <div className="space-y-3 rounded-md border border-border bg-card px-4 py-3 text-sm [--input:var(--border)]">
      {wanted !== null && comments.state === "failed" && (
        <NotRead
          id="overlord-rules-comment-again"
          what="Your comment could not be read, so the form is empty."
          why={comments.error}
          onAgain={comments.refresh}
        />
      )}
      {gone && (
        <p role="status">
          The comment that this rule should be made of is not here any more.
        </p>
      )}
      <RuleFormPanel
        id={ADDING}
        form={
          work?.doing === "edit"
            ? work.form
            : newRuleForm({
                question: questionFor(place.heading, rules.layout),
              })
        }
        page={page}
        onCancel={() => {
          desk.work(ADDING, null);
          go({ heading: place.heading });
        }}
      />
    </div>
  );
}
