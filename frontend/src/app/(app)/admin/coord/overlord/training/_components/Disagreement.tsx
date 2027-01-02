import Link from "next/link";
import { CoordAdminOnly } from "@/components/admin/coord/CoordAdminOnly";
import type { Entry } from "../../_rules/_lib/ruleModel";
import { atTime } from "../../_shared/atTime";
import { decisionHref, LINK, ruleHref } from "../../_shared/links";
import type { TrainingPage } from "../_hooks/useTrainingPage";
import { ruleName } from "../_lib/commentFacts";

/** The comment and a rule say different things, and the comment counted more. */
export function Disagreement({
  comment,
  page: { now, rules, runs },
}: {
  comment: Entry;
  page: TrainingPage;
}) {
  return runs.overruled
    .filter((decided) => decided.comment === comment.id)
    .map(({ decision, rule, at }) => (
      <p
        key={rule}
        className="max-w-prose"
        data-testid="overlord-training-disagrees"
      >
        It says something else than the rule “
        <Link href={ruleHref(rule)} className={LINK}>
          {ruleName(rule, rules.entries)}
        </Link>
        ”, and a comment counts more. So it was{" "}
        <Link
          href={decisionHref(decision.id, decision.session)}
          className={LINK}
        >
          decided by this comment {atTime(at, now)}
        </Link>
        .{" "}
        <CoordAdminOnly>
          {rules.entries.find((entry) => entry.id === rule)?.reach === "program"
            ? "Ask for a change of the rule"
            : "Edit the rule"}
          , or delete the comment.
        </CoordAdminOnly>
      </p>
    ));
}
