"use client";

import Link from "next/link";
import type { LookAgainView } from "../_hooks/useLookAgain";
import { lookAgainPrompt, type LookAgain } from "../_lib/lookAgain";
import { ActionButton } from "../_shared/ActionButton";
import { LINK, SESSIONS_PAGE, startedHref } from "../_shared/links";
import { CopyCommand } from "./CopyCommand";

/** "Look at this session again", and what became of it. */
export function LookAgainOffer({
  order,
  computer,
  looks,
}: {
  order: LookAgain;
  /** The name of the computer that judged the session, where the page knows it. */
  computer?: string | null;
  looks: LookAgainView;
}) {
  const look = looks.of(order.decision);
  if (look?.state === "started") {
    return (
      <p className="text-xs" role="status">
        A session has started. It looks at this one again.{" "}
        {look.agent && (
          <Link href={startedHref(look.agent)} className={LINK}>
            Open it
          </Link>
        )}
      </p>
    );
  }
  return (
    <div className="space-y-1 text-xs">
      <ActionButton
        id={`overlord-activity-look-again-${order.decision}`}
        label="Look at this session again"
        sending="Starting…"
        does="Starts a session on the computer that judged this one. It looks at it once more."
        effect="write"
        disabled={look?.state === "starting"}
        onPress={() => looks.start(order)}
      />
      <div role="status">
        {look?.state === "perhaps" && (
          <p>
            No clear answer came back. A session may have started: look at{" "}
            <Link href={SESSIONS_PAGE} className={LINK}>
              the sessions
            </Link>{" "}
            before you try again.
          </p>
        )}
        {look?.state === "failed" && (
          <div className="space-y-1">
            <p>
              No session was started. {look.why} You can start it yourself: type
              this into a session on the computer{" "}
              {computer ?? look.computer ?? "where it ran"}.
            </p>
            <CopyCommand command={lookAgainPrompt(order)} />
          </div>
        )}
      </div>
    </div>
  );
}
