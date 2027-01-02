import Link from "next/link";
import { CoordAdminOnly } from "@/components/admin/coord/CoordAdminOnly";
import type { OverruledRule } from "@/lib/api/operations/overlordActivity";
import { EntryText } from "../../_rules/_components/EntryText";
import { COMMENTS_DOCUMENT, RULES_DOCUMENT } from "../../_rules/_lib/ruleModel";
import type { Entry } from "../../_rules/_lib/ruleModel";
import { atTime } from "../../_shared/atTime";
import { commentHref, decisionHref, LINK } from "../../_shared/links";

const SIDE = "min-w-0 space-y-1.5 border-t border-border pt-2";

/** Your comment and the rule disagree, and the comment counted more: both texts. */
export function OverruledBy({
  rule,
  comment,
  overruled: { decision, at },
  now,
}: {
  rule: Entry;
  comment: Entry;
  overruled: OverruledRule;
  now: number;
}) {
  return (
    <div className="space-y-3" data-testid="overlord-rules-overruled">
      <p className="max-w-prose">
        Your comment says something else than this rule, and a comment counts
        more. So {atTime(at, now)}{" "}
        <Link
          href={decisionHref(decision.id, decision.session)}
          className={LINK}
        >
          a run followed the comment
        </Link>
        .{" "}
        <CoordAdminOnly>
          {rule.reach === "program"
            ? "Ask for a change of the rule"
            : "Edit the rule"}
          , or delete the comment.
        </CoordAdminOnly>
      </p>
      <div className="grid gap-4 @[45rem]/overlord:grid-cols-2">
        <section className={SIDE}>
          <h4 className="text-xs font-semibold">Your comment</h4>
          <p className="font-medium break-words">
            <Link href={commentHref(comment.id)} className={LINK}>
              {comment.title}
            </Link>
          </p>
          <EntryText document={COMMENTS_DOCUMENT} entry={comment} />
        </section>
        <section className={SIDE}>
          <h4 className="text-xs font-semibold">The rule</h4>
          <p className="font-medium break-words">{rule.title}</p>
          <EntryText document={RULES_DOCUMENT} entry={rule} />
        </section>
      </div>
    </div>
  );
}
