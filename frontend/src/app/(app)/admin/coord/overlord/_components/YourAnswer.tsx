"use client";

import type { Ref } from "react";
import Link from "next/link";
import { CoordAdminOnly } from "@/components/admin/coord/CoordAdminOnly";
import { buttonVariants } from "@/components/ui/button";
import type { Corrections } from "../_hooks/useCorrections";
import type { LookAgainView } from "../_hooks/useLookAgain";
import { saidBefore } from "../_lib/answerForm";
import { agreement, answersFor, canTakeBack } from "../_lib/correction";
import { judgeWords, takeBackHint } from "../_lib/judgeWords";
import { sessionHref } from "../_lib/lineWords";
import { standingVerdict, type Line } from "../_lib/lists";
import { reasonToLook } from "../_lib/lookAgain";
import { alsoAbout, verdictWords } from "../_lib/saidWords";
import type { Entry } from "../_rules/_lib/ruleModel";
import { ActionButton } from "../_shared/ActionButton";
import { LookAgainOffer } from "./LookAgainOffer";
import { UndoOffer } from "./UndoOffer";

/** What you have said about the decision, in full. */
function Said({ line, comment }: { line: Line; comment: Entry | null }) {
  const said = verdictWords(line, comment);
  const words = saidBefore(line, comment).comment;
  const others = comment && alsoAbout(comment);
  if (said === null) return null;
  return (
    <div className="max-w-prose space-y-1">
      <p className="font-medium">{said}</p>
      {words && !said.includes(words) && (
        <blockquote className="border-l-2 border-border pl-3 break-words whitespace-pre-line">
          {words}
        </blockquote>
      )}
      {others && <p className="text-xs text-muted-foreground">{others}</p>}
    </div>
  );
}

/**
 * "Right", "Wrong", what you said before, and what you can do after it. A member
 * of the project reads what was said and can open the session.
 */
export function YourAnswer({
  ref,
  line,
  comment,
  judgesFinish,
  takesComments,
  waits,
  corrections,
  looks,
  onWrong,
}: {
  /** Gets the focus when the form closes. */
  ref: Ref<HTMLDivElement>;
  line: Line;
  /** Your comment on the decision. */
  comment: Entry | null;
  judgesFinish: boolean;
  /** The project keeps your comments; else only a verdict can be stored. */
  takesComments: boolean;
  /** Why nothing can be sent yet; null when it can. */
  waits: string | null;
  corrections: Corrections;
  looks: LookAgainView;
  onWrong: () => void;
}) {
  const { id, session } = line;
  const words = judgeWords(line);
  const judged = comment !== null || standingVerdict(line) !== null;
  const mayAgree = !judged && agreement(line, judgesFinish) !== null;
  const mayCorrect = answersFor(line, takesComments).length > 0;
  const mayTakeBack = canTakeBack(line, comment);
  const off = waits !== null || corrections.of(id)?.busy === true;
  const because = reasonToLook(line, comment);
  const href = sessionHref(session);
  const openSession = href && (
    <Link
      href={href}
      className={buttonVariants({ variant: "outline", size: "sm" })}
    >
      Open session
    </Link>
  );
  return (
    <div
      ref={ref}
      tabIndex={-1}
      className="space-y-3 outline-none empty:hidden"
    >
      {(judged || line.verdict) && <Said line={line} comment={comment} />}
      <CoordAdminOnly fallback={openSession}>
        <div className="flex flex-wrap items-center gap-2">
          {openSession}
          {mayAgree && (
            <ActionButton
              id={`overlord-activity-right-${id}`}
              label={words.right}
              sending="Sending…"
              does={words.hint}
              effect="write"
              disabled={off}
              onPress={() => corrections.agree(line, judgesFinish)}
            />
          )}
          {mayCorrect && (
            <ActionButton
              id={`overlord-activity-detail-wrong-${id}`}
              label={judged ? "Change" : words.wrong}
              does="Opens the form in which you say what was wrong."
              effect="read"
              onPress={onWrong}
            />
          )}
          {mayTakeBack && (
            <ActionButton
              id={`overlord-activity-take-back-${id}`}
              label="Take back"
              sending="Sending…"
              does={takeBackHint(line, comment)}
              effect="write"
              disabled={off}
              onPress={() => corrections.takeBack(line, judgesFinish)}
            />
          )}
          {waits && (
            <p role="status" className="text-xs text-muted-foreground">
              {waits}
            </p>
          )}
        </div>
        <p className="max-w-prose text-xs text-muted-foreground empty:hidden">
          {[
            mayAgree && words.hint,
            mayTakeBack && takeBackHint(line, comment),
            !mayCorrect &&
              "This project keeps no comments, so it cannot store that this was wrong.",
          ]
            .filter(Boolean)
            .join(" ")}
        </p>
        {because && session.id && (
          <>
            <LookAgainOffer
              order={{ decision: id, session: session.id, because }}
              computer={line.computer}
              looks={looks}
            />
            {line.finish === "done" && <UndoOffer session={session.id} />}
          </>
        )}
      </CoordAdminOnly>
    </div>
  );
}
