import type { Entry } from "../../_rules/_lib/ruleModel";
import { lastWords } from "../../_rules/_lib/yourWords";
import { whereFrom } from "../_lib/commentFacts";

/** An agent wrote the comment down: only you know whether it is right. */
export function IsThisRight({ comment, now }: { comment: Entry; now: number }) {
  const noted = lastWords(comment);
  return (
    <section
      aria-labelledby="overlord-is-this-right"
      className="max-w-prose space-y-1.5"
    >
      <h3 id="overlord-is-this-right" className="font-semibold">
        Is this right?
      </h3>
      <blockquote className="border-l-2 border-border pl-3 break-words">
        {noted ? `“${noted}”` : comment.title}
      </blockquote>
      <p className="text-xs text-muted-foreground">
        {whereFrom(comment, now)} No run follows it until you say yes.
      </p>
    </section>
  );
}
