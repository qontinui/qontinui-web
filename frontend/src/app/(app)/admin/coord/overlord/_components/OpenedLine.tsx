"use client";

import { RecordDetail } from "@/components/console";
import type { ActivityPage } from "../_hooks/useActivityPage";
import { useRecord } from "../_hooks/useRecord";
import { waitsFor } from "../_lib/answerForm";
import type { AnswerId } from "../_lib/correction";
import { checkWords, whereWords } from "../_lib/lineWords";
import type { Line } from "../_lib/lists";
import { otherLookNote } from "../_lib/notes";
import { recordGaps } from "../_lib/recordGaps";
import { commentOn } from "../_lib/saidWords";
import { useFocusBack } from "../_shared/useFocusBack";
import { AnswerResult } from "./AnswerResult";
import { CorrectionForm } from "./CorrectionForm";
import { EarlierLooks } from "./EarlierLooks";
import { Fact } from "./Fact";
import { LookFacts } from "./LookFacts";
import { NotRead } from "./NotRead";
import { ToDecide } from "./ToDecide";
import { YourAnswer } from "./YourAnswer";

const MUTED = "max-w-prose text-xs text-muted-foreground";

/** Everything about one decision, and what you say about it. */
export function OpenedLine({ line, page }: { line: Line; page: ActivityPage }) {
  const { now, comments, corrections } = page;
  const record = useRecord(line);
  const { look, earlier } = record;
  const comment = commentOn(line.id, comments.entries);
  const correction = corrections.of(line.id);
  const form = page.formOf(line);
  const next = useFocusBack(form !== null, false);
  const waits = waitsFor(line, record.state, comments.state);
  const takesComments = comments.state !== "absent";
  // Only a finish is checked, so a check says it where the record cannot be read.
  const judgesFinish =
    look?.judgesFinish ?? (line.finish === "done" || line.check !== null);
  const where = whereWords(line, look?.repositories ?? []);
  const notes = [
    record.state !== "loading" &&
      otherLookNote(line, earlier, page.cameFor(line)),
    page.isOutdated(line) &&
      "The overlord has looked at this session again since. You still see the look that your answer is about.",
  ].filter((note) => typeof note === "string");

  const send = async (answer: AnswerId, words: string) => {
    const rules = look?.decidedBy?.rules ?? [];
    const answered = { answer, comment: words, judgesFinish, rules };
    if (await corrections.correct(line, answered)) page.write(line, null);
  };

  return (
    // On the ground of the detail, a field or button edged in `--input` has none.
    <div className="@container/opened [--input:var(--border)]">
      <RecordDetail
        data-testid={`overlord-activity-opened-${line.id}`}
        why={
          <>
            {notes.map((note) => (
              <p key={note} role="status">
                {note}
              </p>
            ))}
            {form && (
              <CorrectionForm
                line={line}
                form={form}
                written={comment}
                takesComments={takesComments}
                waits={waits}
                busy={correction?.busy ?? false}
                onForm={(to) => page.write(line, to)}
                onSend={send}
              />
            )}
            {correction && (
              <AnswerResult
                decision={line.id}
                correction={correction}
                onAgain={form ? null : corrections.again}
              />
            )}
            <ToDecide line={line} />
            {record.state === "loading" && (
              <p role="status" className="text-muted-foreground">
                Reading the full record…
              </p>
            )}
            {record.state === "failed" && (
              <NotRead
                id={`overlord-activity-record-again-${line.id}`}
                what="The full record could not be read."
                why={record.error}
                onAgain={record.again}
              />
            )}
            {look && (
              <LookFacts
                line={line}
                look={look}
                comments={comments.entries}
                now={now}
              />
            )}
            {where && (
              <Fact label="Where">
                <p>{where}</p>
              </Fact>
            )}
          </>
        }
        problems={
          line.check && (
            <Fact label="Daily check">
              <p>{checkWords(line.check, now)}</p>
            </Fact>
          )
        }
        actions={
          <>
            {comments.state === "failed" && (
              <NotRead
                id={`overlord-activity-comments-again-${line.id}`}
                what="Your comments could not be read."
                why={comments.error}
                onAgain={comments.refresh}
              />
            )}
            {!form && (
              <YourAnswer
                ref={next}
                line={line}
                comment={comment}
                judgesFinish={judgesFinish}
                takesComments={takesComments}
                waits={waits}
                corrections={corrections}
                looks={page.looks}
                onWrong={() => page.correct(line)}
              />
            )}
          </>
        }
        history={
          <>
            {earlier.length > 0 && (
              <Fact label="Earlier looks">
                <EarlierLooks id={line.id} looks={earlier} now={now} />
              </Fact>
            )}
            {look?.note && (
              <Fact label="Its own note">
                <p className={`${MUTED} whitespace-pre-line`}>{look.note}</p>
              </Fact>
            )}
            {look && (
              <p className={`${MUTED} empty:hidden`}>
                {recordGaps(line, look)}
              </p>
            )}
          </>
        }
        raw={
          <p className="font-mono text-[10px] break-all text-muted-foreground/60">
            {[
              `decision ${line.id}`,
              line.session.id && `session ${line.session.id}`,
              line.session.coord_id && `coord ${line.session.coord_id}`,
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        }
      />
    </div>
  );
}
