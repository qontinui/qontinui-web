"use client";

/**
 * "Newest questions from agents", the first part of Needs you: each question
 * a person can answer as a row of its own, then the automatic reports as one
 * line with their number. An agent has stopped on each question, so these
 * stand above the approvals that have waited longest.
 */

import Link from "next/link";
import {
  RecordDetail,
  RecordList,
  RecordRow,
  RowTime,
} from "@/components/console";
import { HOME_ATTENTION_BY_KIND } from "@/components/admin/coord/coordHomeStatus";
import {
  HOME_FOLD,
  noQuestionSentence,
  questionCount,
  repeatedCount,
  type WaitingQuestions as Questions,
} from "../_lib/homeTriage";
import { FoldButton, useFold } from "./HomeFold";

const QUESTIONS_HREF = "/admin/coord/questions";

export function WaitingQuestions({
  questions,
  counted,
  failed,
}: {
  questions: Questions | null;
  /** Coord's own count of agent questions; null when not served. */
  counted: number | null;
  failed: boolean;
}) {
  const fold = useFold(questions?.single ?? [], HOME_FOLD.questions);
  const repeated = questions === null ? 0 : repeatedCount(questions);
  const unread =
    questions === null || questions.total === null
      ? 0
      : Math.max(0, questions.total - questions.read);
  const floor = questions?.whole ? "" : "at least ";
  return (
    <div
      className="space-y-1.5"
      data-testid="coord-home.needs-you.questions"
      data-ui-bridge-id="coord-home.needs-you.questions"
    >
      <div className="flex flex-wrap items-baseline gap-x-3">
        <h3 className="m-0 text-sm font-semibold">
          Newest questions from agents
        </h3>
        <Link
          href={QUESTIONS_HREF}
          className="text-sm underline underline-offset-2"
          data-testid="coord-home.needs-you.questions.all"
        >
          {questions?.whole && !failed && !questions.audienceIgnored
            ? `All ${questionCount(questions)} questions`
            : "All questions"}
        </Link>
      </div>
      {questions === null ? (
        <p className="m-0 text-sm text-muted-foreground">
          {failed
            ? "The questions could not be read. Open All questions to see them."
            : "Reading the questions…"}
        </p>
      ) : (
        <>
          {failed && (
            <p className="m-0 text-xs text-muted-foreground">
              The latest read failed; these are from the read before it.
            </p>
          )}
          {questions.audienceIgnored && (
            <p
              className="m-0 text-xs text-destructive"
              data-testid="coord-home.needs-you.questions.audience-ignored"
            >
              Coord answered with questions put to agents too, so not all of
              these are for you.
            </p>
          )}
          <RecordList
            items={fold.shown}
            itemKey={(q) => `question:${q.id}`}
            empty={
              <p className="m-0 text-sm text-muted-foreground">
                {noQuestionSentence(questions, counted, failed)}
              </p>
            }
            renderRow={(q, ctx) => (
              <RecordRow
                identity="question"
                label={<span title={q.text}>{q.text}</span>}
                time={<RowTime at={q.askedAt} verb="Asked" />}
                attention={HOME_ATTENTION_BY_KIND.needs_you}
                expanded={ctx.expanded}
                onToggle={ctx.onToggle}
                data-testid="coord-home.needs-you.question"
              >
                <RecordDetail
                  why={<p className="m-0 whitespace-pre-wrap">{q.text}</p>}
                  problems={
                    q.phase ? (
                      <p className="m-0 text-muted-foreground">
                        For: {q.phase}
                      </p>
                    ) : undefined
                  }
                  actions={
                    <Link
                      href={`${QUESTIONS_HREF}/${encodeURIComponent(q.id)}`}
                      className="text-sm underline underline-offset-2"
                      data-testid="coord-home.needs-you.question.answer"
                    >
                      Answer it ↗
                    </Link>
                  }
                />
              </RecordRow>
            )}
          />
          <FoldButton
            fold={fold}
            noun="questions"
            testId="coord-home.needs-you.questions.more"
          />
          {repeated > 0 && (
            <p
              className="m-0 text-xs text-muted-foreground"
              data-testid="coord-home.needs-you.questions.repeated"
            >
              Not listed: {floor}
              {repeated} automatic report{repeated === 1 ? "" : "s"} (
              {questions.repeated
                .map((r) => `${r.title}: ${r.count}`)
                .join("; ")}
              ).
            </p>
          )}
          {questions.gaps > 0 && (
            <p
              className="m-0 text-xs text-muted-foreground"
              data-testid="coord-home.needs-you.questions.gaps"
            >
              Not listed: {floor}
              {questions.gaps} policy gap
              {questions.gaps === 1 ? "" : "s"}, under Policy gaps on the
              Questions page.
            </p>
          )}
          {unread > 0 && (
            <p className="m-0 text-xs text-muted-foreground">
              {unread} older entries were not read here.
            </p>
          )}
          {questions.total === null && !questions.whole && (
            <p className="m-0 text-xs text-muted-foreground">
              Coord did not say how many wait in all; there may be more.
            </p>
          )}
          {questions.unreadable > 0 && (
            <p className="m-0 text-xs text-muted-foreground">
              {questions.unreadable} more came without a text or an id and
              cannot be listed.
            </p>
          )}
        </>
      )}
    </div>
  );
}
