"use client";

import Link from "next/link";
import { CoordAdminOnly } from "@/components/admin/coord/CoordAdminOnly";
import type { WrongFinish } from "@/lib/api/operations/overlordActivity";
import type { ActivityPage } from "../_hooks/useActivityPage";
import type { LookAgainView } from "../_hooks/useLookAgain";
import {
  checksExplained,
  checksSentence,
  wrongFinishWords,
  wrongListGap,
} from "../_lib/checksLine";
import { sessionHref, sessionName } from "../_lib/lineWords";
import { reasonToCheck } from "../_lib/lookAgain";
import { commentOn } from "../_lib/saidWords";
import type { Entry } from "../_rules/_lib/ruleModel";
import { ClosedLine } from "./ClosedLine";
import { LookAgainOffer } from "./LookAgainOffer";

/** What was missed, who found it and when, and a new look where nobody took one. */
function WrongFinishItem({
  finish,
  now,
  comment,
  looks,
}: {
  finish: WrongFinish;
  now: number;
  /** Your comment on the finish. */
  comment: Entry | null;
  looks: LookAgainView;
}) {
  const { id, session, missed, found_by } = finish;
  const href = sessionHref(session);
  const name = sessionName(session);
  const because = reasonToCheck(finish, comment);
  return (
    <li className="space-y-1 border-l-2 border-border pl-3">
      <p className="font-medium break-words">
        {href ? (
          <Link href={href} className="underline-offset-2 hover:underline">
            {name}
          </Link>
        ) : (
          name
        )}
      </p>
      <p className="break-words empty:hidden">
        {found_by === "operator"
          ? missed && `“${missed}”`
          : (missed ?? "What it had overlooked is not recorded.")}
      </p>
      <p className="text-xs text-muted-foreground">
        {wrongFinishWords(finish, now)}
      </p>
      {because && session.id && (
        <CoordAdminOnly>
          <LookAgainOffer
            order={{ decision: id, session: session.id, because }}
            looks={looks}
          />
        </CoordAdminOnly>
      )}
    </li>
  );
}

/** How often a finish was wrong. Always there, also when it is not known. */
export function ChecksLine({ page }: { page: ActivityPage }) {
  const { activity, now, comments, looks } = page;
  const checks = activity?.checks ?? null;
  const gap = checks && wrongListGap(checks);
  return (
    <ClosedLine
      data-testid="overlord-activity-checks"
      label={checksSentence(activity, now)}
    >
      {checks === null ? (
        <p className="text-muted-foreground">
          How many finishes were checked, and how many were wrong, could not be
          read.
        </p>
      ) : (
        <>
          <p className="text-muted-foreground">{checksExplained(checks)}</p>
          {checks.wrong === 0 && checks.wrong_ones?.length === 0 && (
            <p>None of the checked finishes was wrong.</p>
          )}
          <ul className="space-y-3">
            {checks.wrong_ones?.map((finish) => (
              <WrongFinishItem
                key={finish.id}
                finish={finish}
                now={now}
                comment={commentOn(finish.id, comments.entries)}
                looks={looks}
              />
            ))}
          </ul>
          {gap && <p className="text-xs text-muted-foreground">{gap}</p>}
        </>
      )}
    </ClosedLine>
  );
}
