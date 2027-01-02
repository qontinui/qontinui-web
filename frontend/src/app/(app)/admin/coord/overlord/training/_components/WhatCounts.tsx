import Link from "next/link";
import { LINK, RULES_PAGE } from "../../_shared/links";

/** What counts where a comment, a rule and a limit say different things. */
export function WhatCounts() {
  return (
    <p className="max-w-prose text-xs text-muted-foreground">
      A comment counts more than a rule, but never against the{" "}
      <Link href={RULES_PAGE} target="_blank" className={LINK}>
        fixed limits
      </Link>
      . Of two comments on the same thing the newer one counts.
    </p>
  );
}
