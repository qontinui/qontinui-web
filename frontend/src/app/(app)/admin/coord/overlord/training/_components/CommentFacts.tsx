"use client";

import Link from "next/link";
import { Fact } from "../../_components/Fact";
import { shortId } from "../../_lib/lineWords";
import { Pieces } from "../../_rules/_components/Parts";
import { entryParts } from "../../_rules/_lib/entryParts";
import { usedSentence } from "../../_rules/_lib/entryUse";
import { COMMENTS_DOCUMENT, type Entry } from "../../_rules/_lib/ruleModel";
import { lastWords } from "../../_rules/_lib/yourWords";
import { decisionHref, LINK, ruleHref } from "../../_shared/links";
import type { ActivityView } from "../../_shared/useActivity";
import type { TrainingPage } from "../_hooks/useTrainingPage";
import {
  isOnlyNoted,
  ruleName,
  withoutWords,
  withYourWords,
} from "../_lib/commentFacts";
import { IsThisRight } from "./IsThisRight";
import { WhatCounts } from "./WhatCounts";
import { WhatItAnswered } from "./WhatItAnswered";

/** How often the comment decided, with the way to the last and the wrong decisions. */
function Used({
  id,
  use: { activity, failed },
}: {
  id: string;
  use: ActivityView;
}) {
  const used = activity?.comments_used[id];
  return (
    <>
      <p>
        {usedSentence("comment", id, activity, failed)}{" "}
        {used && (
          <Link
            href={decisionHref(used.last.id, used.last.session)}
            className={LINK}
          >
            Open the last one
          </Link>
        )}
      </p>
      {used && used.wrong_ones.length > 0 && (
        <p className="flex flex-wrap gap-x-2">
          Found wrong:
          {used.wrong_ones.map(({ id, session }) => (
            <Link key={id} href={decisionHref(id, session)} className={LINK}>
              decision {shortId(id)}
            </Link>
          ))}
        </p>
      )}
    </>
  );
}

/** What a comment says, the rules it led to, and what runs make of it. */
export function CommentFacts({
  comment,
  page: { now, rules, use, marks },
}: {
  comment: Entry;
  page: TrainingPage;
}) {
  const noted = isOnlyNoted(comment);
  const asks = comment.state === "suggested";
  const counts = comment.state === "in_force" && comment.words.length > 0;
  const sentences = [
    withoutWords(comment, now),
    ...marks(comment).map(({ means }) => means),
  ].filter(Boolean);
  return (
    <>
      {asks && <IsThisRight comment={comment} now={now} />}
      {sentences.map((sentence) => (
        <p key={sentence} className="max-w-prose">
          {sentence}
        </p>
      ))}
      {entryParts(COMMENTS_DOCUMENT, withYourWords(comment), new Date(now)).map(
        ({ label, items }) => (
          <Fact key={label} label={label}>
            {items.map((pieces, i) => (
              <p key={i}>
                <Pieces pieces={pieces} />
              </p>
            ))}
          </Fact>
        )
      )}
      {noted && !asks && lastWords(comment) && (
        <Fact label="An agent had noted">
          <p>“{lastWords(comment)}”</p>
        </Fact>
      )}
      <WhatItAnswered comment={comment} now={now} />
      {comment.rules.length > 0 && (
        <Fact label="Rules">
          <p>
            It belongs to{" "}
            {comment.rules.length > 1 ? "these rules" : "this rule"} already:
          </p>
          <ul className="space-y-0.5">
            {comment.rules.map((rule) => (
              <li key={rule}>
                <Link href={ruleHref(rule)} className={LINK}>
                  {ruleName(rule, rules.entries)}
                </Link>
              </li>
            ))}
          </ul>
        </Fact>
      )}
      {comment.state === "in_force" && (
        <Fact label="Used by runs">
          <Used id={comment.id} use={use} />
        </Fact>
      )}
      {counts && <WhatCounts />}
    </>
  );
}
