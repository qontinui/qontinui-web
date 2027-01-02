"use client";

import Link from "next/link";
import { useRuleTitles } from "../_hooks/useRuleTitles";
import type { Look } from "../_lib/decisionRecord";
import type { DecidedBy as Decided } from "../_lib/recordedEvidence";
import type { Entry } from "../_rules/_lib/ruleModel";
import { LINK, commentHref, ruleHref } from "../_shared/links";

/** The rules that decided, as they read then, and your comments, as they read now. */
export function DecidedBy({
  decided: { rules, comments, overruled, noRule },
  look,
  yours,
}: {
  decided: Decided;
  look: Look;
  /** Your comments. */
  yours: readonly Entry[];
}) {
  const ruleTitle = useRuleTitles(look);
  const rule = (id: string) => (
    <Link href={ruleHref(id, look.rulesVersion)} className={LINK}>
      {ruleTitle(id)}
    </Link>
  );
  const comment = (id: string) => (
    <Link href={commentHref(id)} className={LINK}>
      {yours.find((entry) => entry.id === id)?.title ?? id}
    </Link>
  );
  return (
    <ul className="space-y-1">
      {rules.map((id) => (
        <li key={`rule ${id}`}>{rule(id)}</li>
      ))}
      {comments.map((id) => (
        <li key={`comment ${id}`}>Your comment: {comment(id)}</li>
      ))}
      {overruled.map((pair) => (
        <li key={`${pair.comment} over ${pair.rule}`}>
          Your comment {comment(pair.comment)} counted more than the rule{" "}
          {rule(pair.rule)}
        </li>
      ))}
      {noRule && <li>No rule fitted. {noRule}</li>}
    </ul>
  );
}
