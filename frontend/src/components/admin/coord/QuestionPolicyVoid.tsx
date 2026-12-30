"use client";

/**
 * QuestionPolicyVoid — the second block on `/admin/coord/questions/[id]`.
 *
 * Plan
 * `2026-12-02-operator-questions-carry-a-policy-void-and-the-question-page-answers-it`
 * (D5). The question block above answers the agent; this block answers the
 * POLICY VOID the question exposed, with the same four parts:
 *
 * 1. **Policy void** — why fleet policy could not answer the question, in the
 *    asker's words (`why_policy_cannot_answer`).
 * 2. **Context** — the clauses the asker consulted (doc · clause · version).
 * 3. **Options** — "Do nothing with policy" FIRST and SELECTED BY DEFAULT,
 *    then one card per suggested clause (label, target `policy/<doc>`, clause
 *    name, collapsible clause text, rationale).
 * 4. **Respond** — optional note + submit, admin only. A suggestion goes
 *    through a confirm step that says what it does: it opens a PENDING policy
 *    proposal for review, it does not change policy.
 *
 * Once answered (`policy_void_response` set) the block is a read-only record:
 * the choice, who, when, and a link to the proposal when one was opened.
 *
 * The record shows the moment coord answers 2xx — built from the row the
 * respond door returns, or from the choice just sent when that body is not a
 * readable row — and the page re-reads behind it. Waiting for the re-read
 * would leave a live submit up until it landed (for ever, if it failed), and a
 * second click is a 409 from coord. The time is shown only once coord's own is
 * read; this browser's clock never stands in for it.
 *
 * A failed answer is told apart by what it proves. A 409 means the void was
 * already answered. A 5xx, a timeout or a lost connection leaves the outcome
 * unknown, unless the 502 says coord was never reached (`writeOutcome.ts`).
 * Both lock the controls and re-read; an unknown one unlocks only when the
 * re-read row still carries no answer (safe: coord locks the row and 409s a
 * second answer), and a re-read that did not land offers "Check again". Any
 * other failure is a refusal: its own sentence, and the controls stay live.
 *
 * A row with no `policy_void` renders a notice instead of the block — the
 * absence is UNKNOWN (the asker may not have recorded one, or this coord does
 * not serve it), never "policy was applied" and never the asker's fault, and
 * there is nothing to answer, so no control is offered. A record that is
 * present but malformed says so, and offers ONLY "Do nothing with policy" +
 * submit, so the operator can still close the void out while no suggestion can
 * be read to propose.
 *
 * That rests on coord's respond contract (`respond_to_policy_void`):
 * `choice: "none"` is accepted on any row; a NON-"none" choice on a row without
 * a `policy_void` is a 422, and only a second answer is a 409.
 */

import { useState } from "react";
import Link from "next/link";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { toast } from "sonner";
import { BookOpen, Scale } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { Textarea } from "@/components/ui/textarea";
import { CollapsiblePanel } from "@/components/console";
import { cn } from "@/lib/utils";
import { respondToPolicyVoid } from "@/lib/api/operations/agentQuestions";
import { operationsErrorMessage } from "@/lib/api/operations/base";
import { CoordAdminOnly, ReadOnlyNotice } from "./CoordAdminOnly";
import { httpStatusOf } from "./httpStatus";
import { formatRelative, type AgentQuestionRow } from "./questionStatus";
import {
  derivePolicyVoid,
  derivePolicyVoidAnswer,
  policyVoidProposalHref,
  type PolicyVoidAnswer,
  type PolicyVoidSuggestion,
} from "./policyVoidRecord";
import { isWriteFailureUnknown, outcomeUnknownReason } from "./writeOutcome";

const NONE = "none";

/** Coord's audit cap on the note; the web backend refuses a longer one. */
const NOTE_MAX_CHARS = 4000;

/** What became of a re-read of the question: `superseded` when a newer read
 *  took its place, so this one says nothing about the row. */
export type RereadOutcome = "read" | "failed" | "superseded";

/** An answer coord did not confirm with a 2xx. `reading` while the row is
 *  re-read; `unread` when that did not settle it; `unrecorded` when the row was
 *  read and still carries no answer. */
interface Unsettled {
  cause: "already-answered" | "unknown";
  state: "reading" | "unread" | "unrecorded";
}

/** The answer fields of a row — what the read-only record renders. */
type PolicyVoidRecord = Pick<
  AgentQuestionRow,
  | "policy_void_response"
  | "policy_void_responded_at"
  | "policy_void_responded_by"
  | "policy_void_proposal_id"
>;

/** The record to show right after a 2xx: the returned row's own answer
 *  fields when it carries them, else the choice that was just sent. The time
 *  is coord's or absent, never this browser's clock. */
function recordAfterAnswer(
  returned: unknown,
  choice: string
): PolicyVoidRecord {
  if (returned && typeof returned === "object" && !Array.isArray(returned)) {
    const row = returned as Partial<AgentQuestionRow>;
    if (
      typeof row.policy_void_response === "string" &&
      row.policy_void_response.trim()
    ) {
      return {
        policy_void_response: row.policy_void_response,
        policy_void_responded_at: row.policy_void_responded_at ?? null,
        policy_void_responded_by: row.policy_void_responded_by ?? null,
        policy_void_proposal_id: row.policy_void_proposal_id ?? null,
      };
    }
  }
  return {
    policy_void_response: choice === NONE ? NONE : `suggestion:${choice}`,
    policy_void_responded_at: null,
    policy_void_responded_by: null,
    policy_void_proposal_id: null,
  };
}

const sectionHeading =
  "flex items-center gap-2 text-sm font-semibold text-muted-foreground uppercase tracking-wider";
const subHeading =
  "text-xs font-semibold text-muted-foreground uppercase tracking-wider";

function answerWords(
  answer: PolicyVoidAnswer,
  suggestions: PolicyVoidSuggestion[],
  /** What this console could not read: the whole list, that one entry, or
   *  neither. */
  unreadable: (index: number) => "list" | "entry" | null
): string {
  if (answer.kind === "none") return "Do nothing with policy";
  if (answer.kind === "suggestion") {
    const s = suggestions.find((x) => x.index === answer.index);
    if (s) return `Propose “${s.label}” (policy/${s.doc})`;
    const words = `Propose suggestion ${answer.index + 1}`;
    switch (unreadable(answer.index)) {
      case "list":
        return `${words} (this record's suggestion list could not be read)`;
      case "entry":
        return `${words} (this console could not read it)`;
      default:
        return words;
    }
  }
  return answer.raw;
}

export function QuestionPolicyVoid({
  question,
  onAnswered,
  onReread,
}: {
  question: AgentQuestionRow;
  /** Called once coord is known to hold an answer (a 2xx, or a 409), so the
   *  page knows the void is answered before its re-read lands, and re-reads
   *  the row. */
  onAnswered: () => Promise<RereadOutcome>;
  /** Re-reads the row WITHOUT calling the void answered: whether it was is
   *  what the re-read settles. */
  onReread: () => Promise<RereadOutcome>;
}) {
  const policyVoid = derivePolicyVoid(question);
  const [choice, setChoice] = useState<string>(NONE);
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  /** Set on a 2xx, so the record replaces the controls without waiting for
   *  the page's re-read. The served row wins once it carries an answer. */
  const [recorded, setRecorded] = useState<PolicyVoidRecord | null>(null);
  const [unsettled, setUnsettled] = useState<Unsettled | null>(null);
  const locked =
    submitting || (unsettled !== null && unsettled.state !== "unrecorded");
  const record: PolicyVoidRecord =
    derivePolicyVoidAnswer(question) || !recorded ? question : recorded;
  const answer = derivePolicyVoidAnswer(record);
  /** Anything but `absent` can be answered — `unreadable` with "none" only. */
  const answerable = policyVoid.kind !== "absent";

  const suggestions =
    policyVoid.kind === "present" ? policyVoid.suggestions : [];
  const chosenSuggestion =
    choice === NONE
      ? null
      : (suggestions.find((s) => String(s.index) === choice) ?? null);
  // A re-read can drop the chosen suggestion. Fall back to the default, and shut
  // a confirm opened for it, so neither comes back if the suggestion does.
  if (choice !== NONE && !chosenSuggestion) {
    setChoice(NONE);
    setConfirmOpen(false);
  }

  const settle = async (cause: Unsettled["cause"]) => {
    setUnsettled({ cause, state: "reading" });
    const outcome =
      cause === "already-answered" ? await onAnswered() : await onReread();
    // A row that now carries an answer shows its record, whatever this says.
    setUnsettled({
      cause,
      state:
        cause === "unknown" && outcome === "read" ? "unrecorded" : "unread",
    });
  };

  const post = async () => {
    if (locked || recorded) return;
    setSubmitting(true);
    setUnsettled(null);
    try {
      const returned = await respondToPolicyVoid(question.question_id, {
        choice,
        note,
      });
      // Show the record now and keep the controls gone; the re-read below
      // only refreshes it. `submitting` stays true on this path on purpose.
      setRecorded(recordAfterAnswer(returned, choice));
      toast.success(
        choice === NONE
          ? "Recorded: no change to policy"
          : "Pending policy proposal opened for review"
      );
      void onAnswered();
    } catch (e) {
      if (httpStatusOf(e) === 409) {
        toast.info("Already answered — re-reading the recorded answer");
        void settle("already-answered");
      } else if (isWriteFailureUnknown(e)) {
        toast.warning(
          `Outcome unknown: ${outcomeUnknownReason(e)} — re-reading`
        );
        void settle("unknown");
      } else {
        toast.error(operationsErrorMessage(e));
      }
      setSubmitting(false);
    }
  };

  const submit = () => {
    if (choice === NONE) {
      void post();
      return;
    }
    setConfirmOpen(true);
  };

  if (policyVoid.kind === "absent" && !answer) {
    return (
      <p
        className="text-sm text-muted-foreground italic rounded-lg border border-dashed border-border px-4 py-3"
        data-testid="coord-question-policy-void-absent"
      >
        No policy-void record is available for this question — the asker may not
        have recorded one, or this coord does not serve it — so why fleet policy
        could not answer it is unknown.
      </p>
    );
  }

  return (
    <section
      data-testid="coord-question-policy-void"
      className="space-y-3 rounded-lg border border-border bg-card/30 px-4 py-3"
    >
      <h2 className={sectionHeading}>
        <Scale className="h-4 w-4" />
        Policy void
      </h2>

      {policyVoid.kind === "present" ? (
        <div className="space-y-1" data-testid="coord-question-policy-void-why">
          <h3 className={subHeading}>Why fleet policy could not answer this</h3>
          <p className="text-sm whitespace-pre-wrap">{policyVoid.why}</p>
        </div>
      ) : policyVoid.kind === "unreadable" ? (
        <p
          className="text-sm text-muted-foreground italic"
          data-testid="coord-question-policy-void-unreadable"
        >
          This question carries a policy-void record this console cannot read
          (it names no reason), so why fleet policy could not answer it is
          unknown.
        </p>
      ) : null}

      {policyVoid.kind === "present" && (
        <CollapsiblePanel
          titleAs="h3"
          className="p-3"
          defaultOpen
          storageKey={`coord-question-policy-void-context:${question.question_id}`}
          icon={<BookOpen className="h-3.5 w-3.5" />}
          title="Context: clauses consulted"
          data-testid="coord-question-policy-void-context"
        >
          {policyVoid.clauses.length > 0 ? (
            <ul className="text-sm space-y-0.5">
              {policyVoid.clauses.map((c, i) => (
                <li
                  key={`${c.doc}-${c.clause}-${i}`}
                  className="font-mono text-xs"
                  data-testid="coord-question-policy-void-clause"
                >
                  {c.doc} · {c.clause}
                  {c.version !== null
                    ? ` · v${c.version}`
                    : c.versionUnreadable
                      ? " · version unreadable"
                      : ""}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-muted-foreground italic">
              {policyVoid.clausesUnreadable || policyVoid.skippedClauses > 0
                ? "No clause to show; see the note below."
                : "The asker listed no readable clause, so which policy it applied is unknown."}
            </p>
          )}
        </CollapsiblePanel>
      )}

      {/* Outside the panel: its collapsed state persists for this question
          across visits, and a collapsed panel must not hide that part of the
          record is unreadable. */}
      {policyVoid.kind === "present" &&
        (policyVoid.clausesUnreadable || policyVoid.skippedClauses > 0) && (
          <p
            className="text-xs text-muted-foreground italic"
            data-testid="coord-question-policy-void-skipped-clauses"
          >
            {policyVoid.clausesUnreadable
              ? "This record's consulted-clause list could not be read, so which policy the asker applied is unknown."
              : `${policyVoid.skippedClauses} consulted clause${
                  policyVoid.skippedClauses === 1 ? "" : "s"
                } in this record could not be read.`}
          </p>
        )}

      {policyVoid.kind === "present" &&
        (policyVoid.suggestionsUnreadable ||
          policyVoid.skippedSuggestions > 0) && (
          <p
            className="text-xs text-muted-foreground italic"
            data-testid="coord-question-policy-void-skipped-suggestions"
          >
            {policyVoid.suggestionsUnreadable
              ? "This record's suggestions could not be read, so whether the asker suggested any clause is unknown."
              : `${policyVoid.skippedSuggestions} suggestion${
                  policyVoid.skippedSuggestions === 1 ? "" : "s"
                } in this record could not be read.`}
          </p>
        )}

      {answer ? (
        <div
          className="space-y-1"
          data-testid="coord-question-policy-void-record"
        >
          <h3 className={subHeading}>Recorded answer</h3>
          <p className="text-sm">
            {answerWords(answer, suggestions, (i) => {
              if (policyVoid.kind !== "present") return null;
              if (policyVoid.suggestionsUnreadable) return "list";
              return policyVoid.skippedSuggestionIndexes.includes(i)
                ? "entry"
                : null;
            })}
          </p>
          <p className="text-xs text-muted-foreground">
            answered
            {record.policy_void_responded_at
              ? ` ${formatRelative(record.policy_void_responded_at)}`
              : record === recorded
                ? ""
                : " (time not recorded)"}
            {record.policy_void_responded_by
              ? ` by ${record.policy_void_responded_by}`
              : ""}
            {!record.policy_void_responded_at && record === recorded
              ? " — the time appears once the question is re-read"
              : ""}
          </p>
          {record.policy_void_proposal_id && (
            <p className="text-sm">
              <Link
                href={policyVoidProposalHref(record.policy_void_proposal_id)}
                className="underline underline-offset-2"
                data-testid="coord-question-policy-void-proposal-link"
              >
                Open the policy proposal
              </Link>
              <span className="text-muted-foreground">
                {" "}
                — policy changes only if it is approved there.
              </span>
            </p>
          )}
          {answer.kind === "suggestion" &&
            !record.policy_void_proposal_id &&
            record === recorded && (
              <p
                className="text-xs text-muted-foreground"
                data-testid="coord-question-policy-void-proposal-pending-link"
              >
                The proposal link appears once the question is re-read.
              </p>
            )}
        </div>
      ) : answerable ? (
        <>
          <div
            className="space-y-2"
            role="radiogroup"
            aria-label="What to do with policy"
            data-testid="coord-question-policy-void-options"
          >
            <h3 className={subHeading}>Options</h3>
            <div className="grid gap-2">
              <OptionCard
                value={NONE}
                selected={choice === NONE}
                onSelect={setChoice}
                disabled={locked}
                title="Do nothing with policy"
                subtitle="Answer the question above as a one-off; no policy proposal is opened."
              />
              {suggestions.map((s) => (
                <OptionCard
                  key={s.index}
                  value={String(s.index)}
                  selected={choice === String(s.index)}
                  onSelect={setChoice}
                  disabled={locked}
                  title={s.label}
                  subtitle={
                    <>
                      Target <span className="font-mono">policy/{s.doc}</span> ·
                      new clause{" "}
                      <span className="font-mono">{s.clauseName}</span>
                    </>
                  }
                >
                  {s.rationale && (
                    <p className="text-xs text-muted-foreground">
                      {s.rationale}
                    </p>
                  )}
                  <CollapsiblePanel
                    titleAs="div"
                    className="p-2"
                    title="Clause text"
                    data-testid="coord-question-policy-void-clause-text"
                  >
                    <div className="prose prose-sm max-w-none dark:prose-invert">
                      <ReactMarkdown remarkPlugins={[remarkGfm]}>
                        {s.clauseText}
                      </ReactMarkdown>
                    </div>
                  </CollapsiblePanel>
                </OptionCard>
              ))}
            </div>
          </div>

          <div
            className="space-y-2"
            data-testid="coord-question-policy-void-respond"
          >
            <h3 className={subHeading}>Respond</h3>
            <CoordAdminOnly
              fallback={
                <div data-testid="coord-question-policy-void-admin-only">
                  <ReadOnlyNotice label="Requires tenant admin — a suggestion opens a policy proposal." />
                </div>
              }
            >
              <Textarea
                rows={2}
                placeholder="Optional note"
                value={note}
                maxLength={NOTE_MAX_CHARS}
                disabled={locked}
                onChange={(e) => setNote(e.target.value)}
                data-testid="coord-question-policy-void-note"
              />
              {note.length >= NOTE_MAX_CHARS && (
                <p
                  className="text-xs text-muted-foreground"
                  role="status"
                  data-testid="coord-question-policy-void-note-limit"
                >
                  Note is at the {NOTE_MAX_CHARS}-character limit; anything
                  beyond it was not kept.
                </p>
              )}
              <div className="flex items-center gap-2">
                <Button
                  onClick={submit}
                  disabled={locked}
                  data-testid="coord-question-policy-void-submit"
                >
                  {submitting
                    ? "Sending..."
                    : unsettled?.state === "reading"
                      ? "Checking..."
                      : choice === NONE
                        ? "Record: no policy change"
                        : "Open policy proposal…"}
                </Button>
                {unsettled?.state === "unread" && (
                  <Button
                    variant="outline"
                    onClick={() => void settle(unsettled.cause)}
                    data-testid="coord-question-policy-void-check-again"
                  >
                    Check again
                  </Button>
                )}
              </div>
              {unsettled && unsettled.state !== "reading" && (
                <p
                  className="text-xs text-muted-foreground"
                  role="status"
                  data-testid="coord-question-policy-void-unsettled"
                >
                  {unsettled.state === "unrecorded"
                    ? "The last attempt was not recorded when this was re-read. You can send it again; coord refuses a second answer."
                    : unsettled.cause === "already-answered"
                      ? "Already answered; the recorded answer could not be read."
                      : "Whether your answer was recorded is unknown."}
                </p>
              )}
            </CoordAdminOnly>
          </div>

          <ConfirmDestructiveDialog
            open={confirmOpen && chosenSuggestion != null}
            onOpenChange={(open) => {
              if (!open) setConfirmOpen(false);
            }}
            title="Open a pending policy proposal?"
            description={
              <>
                This opens a PENDING proposal to add the clause{" "}
                <span className="font-mono">
                  {chosenSuggestion?.clauseName}
                </span>{" "}
                to{" "}
                <span className="font-mono">
                  policy/{chosenSuggestion?.doc}
                </span>{" "}
                for review. It does not change policy: the clause takes effect
                only if the proposal is approved on its own page.
              </>
            }
            confirmLabel="Open proposal"
            busy={locked}
            onConfirm={() => {
              setConfirmOpen(false);
              void post();
            }}
            testId="coord-question-policy-void-confirm"
          />
        </>
      ) : null}
    </section>
  );
}

function OptionCard({
  value,
  selected,
  onSelect,
  disabled,
  title,
  subtitle,
  children,
}: {
  value: string;
  selected: boolean;
  onSelect: (value: string) => void;
  /** While an answer is being sent or settled: what is shown stays what was
   *  sent. */
  disabled: boolean;
  title: string;
  subtitle: React.ReactNode;
  children?: React.ReactNode;
}) {
  const inputId = `coord-question-policy-void-option-${value}`;
  return (
    <div
      data-testid="coord-question-policy-void-option"
      data-option-value={value}
      data-selected={selected ? "true" : "false"}
      className={cn(
        "border rounded-md p-3 space-y-2 transition-colors",
        selected ? "border-primary bg-primary/5" : "border-border"
      )}
    >
      <label
        htmlFor={inputId}
        className={cn(
          "flex items-start gap-2",
          disabled ? "cursor-not-allowed" : "cursor-pointer"
        )}
      >
        <input
          id={inputId}
          type="radio"
          name="coord-question-policy-void-choice"
          value={value}
          checked={selected}
          disabled={disabled}
          onChange={() => onSelect(value)}
          className="mt-1"
        />
        <span className="space-y-0.5">
          <span className="block text-sm font-medium">{title}</span>
          <span className="block text-xs text-muted-foreground">
            {subtitle}
          </span>
        </span>
      </label>
      {children}
    </div>
  );
}
