"use client";

import Link from "next/link";
import type { RefObject } from "react";

import { httpStatusOf } from "@/components/admin/coord/httpStatus";
import { UUID_RE } from "@/components/admin/coord/spawnModel";
import { LoadFailureWithRetry } from "@/components/overview/LoadFailureWithRetry";
import { Button } from "@/components/ui/button";
import type { QueryRead } from "@/hooks/use-query-read";

/** Said of a run only: a list of a run that exists cannot be missing. */
const NOT_FOUND = {
  "this run": "This run was not found.",
  "one of the two runs": "One of the two runs was not found.",
} as const;

type RunLoadFailureProps = {
  /** A read as the hooks in `useTesting` return it. */
  read: Pick<QueryRead<unknown>, "failure" | "isRetrying" | "retry">;
  /** The heading of the run or list, which takes the focus once it is read. */
  focusAfterwards: RefObject<HTMLElement | null>;
} & (
  | {
      what: keyof typeof NOT_FOUND;
      /** The run ids of the address: one that is no id names no run. */
      runIds: string[];
      /** The way back to the runs, for a page without a Back button. */
      runsHref?: string;
    }
  | { what: "the steps" | "the steps of this run" | "the deficiencies" }
);

/**
 * Says what could not be read and why, and offers to read it again. It renders
 * nothing while there is no failure, so a page can put it above a run that
 * stays on screen when a later read fails.
 */
export function RunLoadFailure(props: RunLoadFailureProps) {
  const { failure } = props.read;
  if (failure === null) return null;

  if (
    "runIds" in props &&
    (httpStatusOf(failure) === 404 ||
      !props.runIds.every((id) => UUID_RE.test(id)))
  ) {
    return (
      <div role="alert" className="border-l-2 border-destructive pl-4">
        <p className="text-[15px] leading-relaxed text-foreground">
          {NOT_FOUND[props.what]} The link may be wrong, the run may have been
          deleted, or its project may not be shared with you.
        </p>
        {props.runsHref && (
          <Button asChild variant="outline" size="sm" className="mt-3">
            <Link href={props.runsHref}>Back to the runs</Link>
          </Button>
        )}
      </div>
    );
  }

  return (
    <LoadFailureWithRetry
      what={props.what}
      read={props.read}
      focusAfterwards={props.focusAfterwards}
      announce={"runIds" in props}
    />
  );
}
