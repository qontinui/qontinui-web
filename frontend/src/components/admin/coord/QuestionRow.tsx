"use client";

/**
 * QuestionRow — one `coord.agent_questions` row, with its detail on click.
 *
 * The collapsed row is the question, what it is about, its age and, while it
 * waits, an **Answer** link to `/admin/coord/questions/[id]`, where the answer
 * is given. The detail carries what is needed to decide whether to go there:
 * the whole question, the agent's recommendation, each offered answer with
 * what it means, and the whole context.
 *
 * Three shapes, read off `deriveQuestionStatus` and never off the raw columns:
 * waiting, answered, and withdrawn — a question whose reason went away, which
 * shows that reason (`QuestionWithdrawalRecord`, shared with the answer page)
 * and never an answer. The badge appears only for withdrawn: in a tab where
 * every row waits, a badge that says so on each of them says nothing.
 *
 * A row whose `effect_kind` is not `none` mirrors a decision another table
 * owns (a gate, a policy proposal); it carries a `<QuestionEffectChip>` and a
 * link to that decision's own page in the detail.
 */

import type { MouseEvent } from "react";
import Link from "next/link";
import { ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { RecordDetail, RowTime, StatusBadge } from "@/components/console";
import {
  QUESTION_STATUS_PALETTE,
  QUESTION_TERMINAL_KINDS,
  deriveQuestionStatus,
  truncate,
  type AgentQuestionRow,
} from "@/components/admin/coord/questionStatus";
import {
  questionChoices,
  questionSubject,
  questionText,
  type QuestionSubject,
} from "@/components/admin/coord/questionInbox";
import { InboxRow } from "@/components/admin/coord/InboxRow";
import { QuestionRecommendation } from "@/components/admin/coord/QuestionRecommendation";
import { QuestionWithdrawalRecord } from "@/components/admin/coord/QuestionWithdrawalRecord";
import { QuestionEffectChip } from "@/components/admin/coord/QuestionEffectChip";
import {
  deriveQuestionEffect,
  effectDecisionsFor,
} from "@/components/admin/coord/questionEffect";

export type { AgentQuestionRow };

/**
 * Report an opened question only when this page is left for it: a click that
 * opens another tab leaves the list where it is.
 */
function leaveFor(questionId: string, onOpen?: (questionId: string) => void) {
  return (e: MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    onOpen?.(questionId);
  };
}

/** The link that leads to the answer page, named for the question it opens. */
export function AnswerLink({
  question,
  onOpen,
}: {
  question: AgentQuestionRow;
  onOpen?: (questionId: string) => void;
}) {
  return (
    <Button asChild variant="outline" size="sm" className="h-7">
      <Link
        href={`/admin/coord/questions/${question.question_id}`}
        onClick={leaveFor(question.question_id, onOpen)}
        aria-label={`Answer: ${truncate(questionText(question), 80)}`}
        data-testid="coord-question-answer"
      >
        Answer
      </Link>
    </Button>
  );
}

/** The offered answers, each with what it means when the asker said so. */
export function ChoiceList({ question }: { question: AgentQuestionRow }) {
  const choices = questionChoices(question);
  if (choices.length === 0) return null;
  return (
    <div className="text-xs" data-testid="coord-question-choices">
      <p className="text-muted-foreground">Answers offered:</p>
      <ul className="mt-1 list-disc space-y-1 pl-4">
        {choices.map((c, i) => (
          <li key={`${i}-${c.label}`} className="break-words">
            <span className="font-medium text-foreground">{c.label}</span>
            {c.description && (
              <span className="text-foreground/80"> — {c.description}</span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function SubjectLink({ subject }: { subject: QuestionSubject }) {
  return (
    <Button asChild variant="outline" size="sm" className="max-w-full">
      <Link
        href={subject.href}
        title={subject.title}
        target={subject.external ? "_blank" : undefined}
        rel={subject.external ? "noreferrer" : undefined}
        data-testid="coord-question-subject-link"
      >
        <span className="min-w-0 truncate">Open {subject.label}</span>
        {subject.external && <ExternalLink className="h-3 w-3" />}
      </Link>
    </Button>
  );
}

export function QuestionRow({
  question,
  expanded,
  onToggle,
  onOpen,
}: {
  question: AgentQuestionRow;
  expanded: boolean;
  onToggle: () => void;
  /** Told when the operator leaves for the answer page. */
  onOpen?: (questionId: string) => void;
}) {
  const status = deriveQuestionStatus(question);
  const withdrawn = status.kind === "withdrawn";
  const answered = status.kind === "answered";
  const terminal = QUESTION_TERMINAL_KINDS.has(status.kind);
  const effect = deriveQuestionEffect(question);
  // The same decision gate the answer page applies: only a row whose own
  // options match the known vocabulary is described as button-decidable.
  const { decisions } = effectDecisionsFor(effect, question.options ?? null);
  const subject = questionSubject(question);

  return (
    <InboxRow
      data-testid="coord-question-card"
      rowKey={question.question_id}
      expanded={expanded}
      onToggle={onToggle}
      attention={status.attention}
      statusKind={status.kind}
      className={terminal ? "opacity-70 hover:opacity-100" : undefined}
      text={questionText(question)}
      aside={
        <>
          {withdrawn && (
            <StatusBadge status={status} palette={QUESTION_STATUS_PALETTE} />
          )}
          <QuestionEffectChip effect={effect} />
          {answered ? (
            <span
              className="min-w-0 truncate"
              title={question.response ?? undefined}
            >
              {question.response
                ? `Answer: ${question.response}`
                : "no answer text recorded"}
            </span>
          ) : (
            subject && (
              <span
                className="min-w-0 truncate"
                title={subject.title}
                data-testid="coord-question-subject"
              >
                {subject.label}
              </span>
            )
          )}
        </>
      }
      time={
        answered ? (
          <RowTime at={question.responded_at} verb="Answered" />
        ) : (
          <RowTime
            at={question.created_at ?? null}
            verb="Asked"
            absent={{
              label: "no date",
              title: "coord recorded no date for this question",
            }}
          />
        )
      }
      action={
        terminal ? undefined : (
          <AnswerLink question={question} onOpen={onOpen} />
        )
      }
    >
      <RecordDetail
        why={
          <p className="text-sm text-foreground whitespace-pre-wrap break-words">
            {question.question}
          </p>
        }
        problems={
          <>
            {!terminal && (
              <QuestionRecommendation questionId={question.question_id} />
            )}
            <ChoiceList question={question} />
            {question.plan_phase && (
              <div className="text-xs" data-testid="coord-question-plan-phase">
                <span className="text-muted-foreground">Plan phase: </span>
                <span className="text-foreground/90">
                  {question.plan_phase}
                </span>
              </div>
            )}
            {question.context && (
              <div className="text-xs" data-testid="coord-question-context">
                <p className="text-muted-foreground">Context:</p>
                <p className="mt-1 max-w-[80ch] whitespace-pre-wrap break-words text-foreground/90">
                  {question.context}
                </p>
              </div>
            )}
          </>
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              asChild
              variant={terminal ? "outline" : "default"}
              size="sm"
            >
              <Link
                href={`/admin/coord/questions/${question.question_id}`}
                onClick={leaveFor(question.question_id, onOpen)}
                data-testid="coord-question-card-link"
              >
                {terminal ? "Open full page" : "Answer this question"}
              </Link>
            </Button>
            {effect?.href && (
              <Button asChild variant="outline" size="sm">
                <Link
                  href={effect.href}
                  data-testid="coord-question-effect-link"
                  title={effect.title}
                >
                  Open {effect.label}
                </Link>
              </Button>
            )}
            {subject && <SubjectLink subject={subject} />}
            {!terminal && decisions && (
              <span className="text-xs text-muted-foreground">
                {`decide it there: ${decisions.map((d) => d.value).join(" / ")}`}
              </span>
            )}
          </div>
        }
        history={
          withdrawn ? (
            <QuestionWithdrawalRecord
              question={question}
              testId="coord-question-withdrawal"
            />
          ) : answered ? (
            <div className="text-xs" data-testid="coord-question-response">
              <span className="text-muted-foreground">Answered </span>
              <RowTime at={question.responded_at ?? null} verb="Answered" />
              {question.responded_by_operator && (
                <span className="text-muted-foreground">
                  {" "}
                  by {question.responded_by_operator}
                </span>
              )}
              {question.response && (
                <p className="mt-1 whitespace-pre-wrap text-foreground/90">
                  {question.response}
                </p>
              )}
            </div>
          ) : undefined
        }
        raw={
          <div className="font-mono text-[10px] text-muted-foreground/60 break-all">
            question {question.question_id}
            {question.agent_id ? ` · agent ${question.agent_id}` : ""}
          </div>
        }
      />
    </InboxRow>
  );
}
