"use client";

import Link from "next/link";
import type { DocumentView } from "../../_rules/_hooks/useOverlordDocument";
import type { Entry } from "../../_rules/_lib/ruleModel";
import { commentHref, LINK } from "../../_shared/links";

/** Your comments on such cases, each of which opens beside this page. */
export function CommentLinks({
  says,
  comments,
  view,
}: {
  /** What is true of them; only said when there are any. */
  says: string;
  comments: readonly Entry[];
  view: Pick<DocumentView, "state">;
}) {
  if (view.state === "failed") {
    return (
      <p className="max-w-prose">
        Your comments could not be read, so it is not known which of them are on
        such cases. They count more than a rule.
      </p>
    );
  }
  if (comments.length === 0) return null;
  return (
    <div className="max-w-prose space-y-1">
      <p>{says}</p>
      <ul className="list-disc space-y-0.5 pl-4">
        {comments.map(({ id, title }) => (
          <li key={id} className="break-words">
            <Link href={commentHref(id)} target="_blank" className={LINK}>
              {title}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
