"use client";

import { useId } from "react";
import { Label } from "@/components/ui/label";
import { NOT_SORTED } from "../../_rules/_lib/ruleLayout";
import type { Layout } from "../../_rules/_lib/ruleLayout";

/** Under which question of the page the rule stands. */
export function QuestionField({
  question,
  layout,
  disabled,
  onQuestion,
}: {
  question: string | null;
  layout: Layout;
  disabled: boolean;
  onQuestion: (question: string | null) => void;
}) {
  const id = useId();
  const known = layout.headings.some((h) =>
    h.questions.some(({ slug }) => slug === question)
  );
  // A question that the page does not know stays with the rule until you choose one.
  const none = known ? "" : (question ?? "");
  return (
    <div className="max-w-prose space-y-1">
      <Label htmlFor={id}>Heading</Label>
      <select
        id={id}
        className="h-9 w-full rounded-md border border-input bg-background px-2 text-base text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 md:text-sm"
        value={question ?? ""}
        disabled={disabled}
        onChange={(e) => onQuestion(e.target.value || null)}
      >
        <option value={none}>None yet: it stands under “{NOT_SORTED}”</option>
        {layout.headings.map(({ title, questions }) => (
          <optgroup key={title} label={title}>
            {questions.map(({ slug, text }) => (
              <option key={slug} value={slug}>
                {text}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
    </div>
  );
}
