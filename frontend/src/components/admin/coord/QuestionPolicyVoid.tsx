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
 * second click is a 409 from coord.
 *
 * A row with no `policy_void` renders a notice instead of the block — the
 * absence is UNKNOWN (the asker did not say), never "policy was applied", and
 * there is nothing to answer, so no control is offered. A record that is
 * present but malformed says so, and offers ONLY "Do nothing with policy" +
 * submit, so the operator can still close the void out while no suggestion can
 * be read to propose.
 *
 * That rests on the respond contract as the qontinui-coord change DESIGNS it
 * (in flight, not landed): `choice: "none"` is accepted on any row; a
 * NON-"none" choice on a row without a `policy_void` is a 422.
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
import { CoordAdminOnly, ReadOnlyNotice } from "./CoordAdminOnly";
import { formatRelative, type AgentQuestionRow } from "./questionStatus";
import {
  derivePolicyVoid,
  derivePolicyVoidAnswer,
  policyVoidProposalHref,
  type PolicyVoidAnswer,
  type PolicyVoidSuggestion,
} from "./policyVoidRecord";

const NONE = "none";

/** The answer fields of a row — what the read-only record renders. */
type PolicyVoidRecord = Pick<
  AgentQuestionRow,
  | "policy_void_response"
  | "policy_void_responded_at"
  | "policy_void_responded_by"
  | "policy_void_proposal_id"
>;

/** The record to show right after a 2xx: the returned row's own answer
 *  fields when it carries them, else the choice that was just sent. */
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
    policy_void_responded_at: new Date().toISOString(),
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
  isUnreadable: (index: number) => boolean
): string {
  if (answer.kind === "none") return "Do nothing with policy";
  if (answer.kind === "suggestion") {
    const s = suggestions.find((x) => x.index === answer.index);
    if (s) return `Propose “${s.label}” (policy/${s.doc})`;
    return isUnreadable(answer.index)
      ? `Propose suggestion ${answer.index + 1} (this console could not read it)`
      : `Propose suggestion ${answer.index + 1}`;
  }
  return answer.raw;
}

export function QuestionPolicyVoid({
  question,
  onAnswered,
}: {
  question: AgentQuestionRow;
  /** Called after coord recorded the answer (2xx), so the page knows the void
   *  is answered before its re-read lands, and re-reads the row. */
  onAnswered: () => void;
}) {
  const policyVoid = derivePolicyVoid(question);
  const [choice, setChoice] = useState<string>(NONE);
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  /** Set on a 2xx, so the record replaces the controls without waiting for
   *  the page's re-read. The served row wins once it carries an answer. */
  const [recorded, setRecorded] = useState<PolicyVoidRecord | null>(null);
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

  const post = async () => {
    if (submitting || recorded) return;
    setSubmitting(true);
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
      onAnswered();
    } catch (e) {
      toast.error(
        e instanceof Error ? e.message : "Failed to answer the policy void"
      );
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
        This question reached you without a policy-void record: the asker did
        not state why fleet policy could not answer it.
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
          storageKey="coord-question-policy-void-context"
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
                  {c.version !== null ? ` · v${c.version}` : ""}
                </li>
              ))}
            </ul>
          ) : policyVoid.clausesUnreadable ||
            policyVoid.skippedClauses > 0 ? null : (
            <p className="text-xs text-muted-foreground italic">
              The asker listed no readable clause, so which policy it applied is
              unknown.
            </p>
          )}
          {policyVoid.clausesUnreadable ? (
            <p
              className="text-xs text-muted-foreground italic"
              data-testid="coord-question-policy-void-skipped-clauses"
            >
              This record&apos;s consulted-clause list could not be read, so
              which policy the asker applied is unknown.
            </p>
          ) : policyVoid.skippedClauses > 0 ? (
            <p
              className="text-xs text-muted-foreground italic"
              data-testid="coord-question-policy-void-skipped-clauses"
            >
              {policyVoid.skippedClauses} consulted clause
              {policyVoid.skippedClauses === 1 ? "" : "s"} in this record could
              not be read.
            </p>
          ) : null}
        </CollapsiblePanel>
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
            {answerWords(
              answer,
              suggestions,
              (i) =>
                policyVoid.kind === "present" &&
                (policyVoid.suggestionsUnreadable ||
                  policyVoid.skippedSuggestionIndexes.includes(i))
            )}
          </p>
          <p className="text-xs text-muted-foreground">
            answered{" "}
            {record.policy_void_responded_at
              ? formatRelative(record.policy_void_responded_at)
              : "(time not recorded)"}
            {record.policy_void_responded_by
              ? ` by ${record.policy_void_responded_by}`
              : ""}
          </p>
          {record.policy_void_proposal_id && (
            <p className="text-sm">
              <Link
                href={policyVoidProposalHref(record.policy_void_proposal_id)}
                className="underline underline-offset-2"
                data-testid="coord-question-policy-void-proposal-link"
              >
                Open the pending policy proposal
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
                title="Do nothing with policy"
                subtitle="Answer the question above as a one-off; no policy proposal is opened."
              />
              {suggestions.map((s) => (
                <OptionCard
                  key={s.index}
                  value={String(s.index)}
                  selected={choice === String(s.index)}
                  onSelect={setChoice}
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
                onChange={(e) => setNote(e.target.value)}
                data-testid="coord-question-policy-void-note"
              />
              <div className="flex items-center gap-2">
                <Button
                  onClick={submit}
                  disabled={submitting}
                  data-testid="coord-question-policy-void-submit"
                >
                  {submitting
                    ? "Sending..."
                    : choice === NONE
                      ? "Record: no policy change"
                      : "Open policy proposal…"}
                </Button>
              </div>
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
            busy={submitting}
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
  title,
  subtitle,
  children,
}: {
  value: string;
  selected: boolean;
  onSelect: (value: string) => void;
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
        className="flex items-start gap-2 cursor-pointer"
      >
        <input
          id={inputId}
          type="radio"
          name="coord-question-policy-void-choice"
          value={value}
          checked={selected}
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
