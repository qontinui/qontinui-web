"use client";

/**
 * /admin/coord/questions/[id] — single agent-question detail + responder.
 *
 * Plan `2026-05-19-coordinator-production-readiness.md` Phase 3 (Wave 3a).
 *
 * Renders the full question, free-form context (markdown), and the
 * `options` JSONB as selectable cards. The operator can:
 *   1. Click an option card → its value is staged in the response textarea
 *   2. Edit the textarea freely
 *   3. Submit — POST /api/v1/operations/agent-questions/:id/respond with
 *      `{response, responded_by_operator}` where responded_by_operator is
 *      the current admin's email.
 *
 * On success: toast + redirect back to /admin/coord/questions (unless the
 * row's policy void is still open — see the last section). Already-
 * answered questions render in a read-only mode with the prior response
 * displayed and the submit composer disabled.
 *
 * ## Console style (Phase 3 Wave 3)
 *
 * The ROUTE survives (D1 — this page is a workspace: it has its own actions,
 * its own composer, and a deep link operators paste). What changed is chrome,
 * per `frontend/docs/console-ui-style-guide.md`:
 *
 * - **R9** — the four `<Card><CardHeader><CardTitle>` section wrappers are
 *   gone. None of them was a page title, but each cost ~72px of header to
 *   label a section a one-line heading labels just as well, and four of them
 *   stacked pushed the composer — the thing the operator came here to use —
 *   below the fold on a laptop.
 * - **R3/R4** — the question's state is now a `<StatusBadge>` off
 *   `deriveQuestionStatus`, the SAME derivation `/questions` renders, with the
 *   matching left-edge accent. It used to be a hand-rolled
 *   `answered ? "secondary" : "default"` badge saying "pending", which is the
 *   one state R3 files as red: an unanswered question is an agent that has
 *   STOPPED, and nothing but this page clears it. The list said so; the detail
 *   route did not.
 * - **R7** — free-form `Context` is supporting material, so it collapses. It
 *   opens by default (you usually need it to answer) and its open/closed
 *   choice persists.
 *
 * ## Absence is UNKNOWN, not "not found" (follow-up to #1110)
 *
 * #1110 removed the false all-clear from the INBOX and amended the style
 * guide's R6 to say a failed read needs its own flag that every derived
 * surface consults — "`RecordList`'s `empty` slot included". Its sweep was of
 * `empty=` slots, so it did not reach the shape here: a bare `: (` arm on a
 * `question === null` ternary, which is the same slot hand-rolled. That arm
 * said **"Question {id} not found."** for a read that FAILED, which is the
 * inbox's green all-clear in the singular — it tells the operator the question
 * is gone, and nothing else on the page contradicts it.
 *
 * The correction has to stop short of the opposite error. A **404 is coord
 * ANSWERING** — it holds no such row — and is the ordinary outcome of a stale
 * deep link, so it keeps the calm, definite copy. Only a read that never
 * landed is unknown. Three things follow: `extractQuestion` refuses an
 * unrecognised 200 instead of casting it into a live composer; `fetchSeq`
 * drops a superseded read so an `[id]` change cannot paint the previous
 * question under the new id; and the empty-`id` bail clears `loading` instead
 * of leaving the skeleton up forever.
 *
 * ## Three terminal shapes, not two
 *
 * Plan
 * `2026-09-20-a-pending-operator-question-outlives-the-condition-that-motivated-it`
 * Phase 4 adds `withdrawn` — a question retired because its premise died
 * rather than because anyone decided anything. It leaves `responded_at` NULL,
 * so the page's old `answered` predicate read it as PENDING and put a live
 * composer under a "withdrawn" badge. The predicate is now three-valued and
 * matches `deriveQuestionStatus` kind for kind; see `terminal` below.
 *
 * Every authored `data-testid` is carried across unchanged (D4a):
 * `coord-question-detail-page`, `coord-question-back-btn`,
 * `coord-question-meta`, `coord-question-context`, `coord-question-options`,
 * `coord-question-option-card`, `coord-question-respond`,
 * `coord-question-response-textarea`, `coord-question-submit`. Phase 4 adds
 * one: `coord-question-withdrawal-detail`, this page's withdrawal block —
 * named apart from the inbox row's `coord-question-withdrawal` so a test can
 * say which surface it is asserting on.
 *
 * ## The recommendation survives the click from "needs you"
 *
 * Plan
 * `2026-09-20-what-is-the-state-of-my-projects-and-what-needs-me-is-answerable-from-one-screen`
 * Phase 3. The asker's recommendation and what overturning it costs show here,
 * where the decision is made, under the arms of `deriveQuestionForkShape`
 * (`coord-question-recommendation`, `coord-question-no-recommendation`).
 *
 * ## Decision effects — answered through the effect's own core
 *
 * Plan
 * `2026-09-12-one-decision-row-one-inbox-clause-model-is-the-home-for-proposed-policy`
 * Phases 2–3. A row whose `effect_kind` is `gate` or `proposal` MIRRORS a
 * decision another table owns, and coord routes an answer to it through that
 * effect's core (gate approve/reject, proposal `decide_core`). Such a row takes
 * only the effect's canonical values — `met`/`not_met`, `approve`/`reject` —
 * so the free-text composer and the option cards are replaced by one button
 * per value (`coord-question-effect-decisions`, each
 * `coord-question-effect-decision`), posting `{response: <value>,
 * responded_by_operator}` to the SAME `/respond` door. No new endpoint.
 * Free text there would be an answer coord's effect core cannot apply.
 *
 * Three guards on that: (1) a button is offered only when the row's OWN
 * `options` equal the known vocabulary (`effectDecisionsFor`) — any
 * disagreement falls back to the composer with a notice
 * (`coord-question-effect-mismatch`); (2) a proposal row links its diff
 * (`coord-question-effect-review-link`), and the two DECISIVE values — proposal
 * "approve" (applies a policy edit) and gate "met" (clears the gate, which
 * fires its continuation) — go through a `ConfirmDestructiveDialog`, whether
 * they come from a button or from the fallback composer's free text
 * (`decisiveValueFor`); (3) the web backend gates an effect row's answer on
 * tenant admin and stamps `responded_by_operator` from the AUTHENTICATED user,
 * so the body's value is sent but not relied on — and the buttons are hidden
 * behind `CoordAdminOnly` (a "requires tenant admin" notice,
 * `coord-question-effect-admin-only`, in their place) so a Developer is not
 * offered a control the server will refuse. A
 * `clause` row (reserved, Phase 1b) or a kind this build does not recognise
 * has no fixed vocabulary here and keeps the composer. The meta block carries
 * a linked `<QuestionEffectChip>` to the effect's own page. A row with no
 * effect renders exactly as before.
 *
 * ## The policy void — a second question/context/options/respond block
 *
 * Plan
 * `2026-12-02-operator-questions-carry-a-policy-void-and-the-question-page-answers-it`.
 * A question should reach the operator only when served fleet policy could not
 * answer it, and the asker records why in `policy_void`. Below the question
 * block, `<QuestionPolicyVoid>` (`coord-question-policy-void`) renders that
 * record with the same four parts — why policy could not answer, the clauses
 * consulted, option cards (`coord-question-policy-void-option`: "Do nothing
 * with policy" first and selected by default, then one per suggested clause),
 * and an admin-only respond (`coord-question-policy-void-submit`) that posts to
 * `/agent-questions/{id}/policy-void/respond`. A suggestion is confirmed first:
 * it opens a PENDING policy proposal, it does not change policy. Answering the
 * void is independent of answering the question, so the page stays put and
 * re-reads the row; the answered block links the proposal. For the same
 * reason, answering the QUESTION no longer returns a coord admin to the list
 * while the row's void is still open (anyone else is offered no control over
 * the void, so nothing holds them here) — the page re-reads, the toast says the void is
 * still waiting, and the composer locks at once on the 2xx (`sentAnswer`) so
 * the sent text cannot be posted twice. A void the block has just answered
 * counts as answered here even before the re-read shows it. A row with no
 * record shows `coord-question-policy-void-absent` — unknown, not "policy was
 * applied".
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { ArrowLeft, FileText, Inbox } from "lucide-react";
import {
  CollapsiblePanel,
  RowTime,
  StatusBadge,
  rowAccentProps,
} from "@/components/console";
import { useAuth } from "@/contexts/auth-context";
import { cn } from "@/lib/utils";
import {
  fetchAgentQuestion,
  respondToAgentQuestion,
} from "@/lib/api/operations/agentQuestions";
import { httpStatusOf } from "@/components/admin/coord/httpStatus";
import { NEEDS_UNREADABLE_WORDS } from "@/components/admin/coord/coordHomeStatus";
import {
  QUESTION_STATUS_PALETTE,
  QUESTION_TERMINAL_KINDS,
  deriveQuestionForkShape,
  deriveQuestionStatus,
  formatRelative,
  type AgentQuestionOption,
  type AgentQuestionRow,
} from "@/components/admin/coord/questionStatus";
import { QuestionWithdrawalRecord } from "@/components/admin/coord/QuestionWithdrawalRecord";
import { QuestionEffectChip } from "@/components/admin/coord/QuestionEffectChip";
import {
  QuestionPolicyVoid,
  type RereadOutcome,
} from "@/components/admin/coord/QuestionPolicyVoid";
import {
  derivePolicyVoid,
  derivePolicyVoidAnswer,
} from "@/components/admin/coord/policyVoidRecord";
import {
  CoordAdminOnly,
  ReadOnlyNotice,
} from "@/components/admin/coord/CoordAdminOnly";
import {
  deriveQuestionEffect,
  effectDecisionsFor,
  type QuestionEffect,
} from "@/components/admin/coord/questionEffect";

/**
 * A 200 whose body is not a question row is UNKNOWN, not a missing question.
 *
 * The list route learned this as `extractQuestions` (#1110): `?? []` turned an
 * unrecognised 200 into a confident zero. The blind `httpClient.get<Row>` cast
 * here was the same mistake with a worse landing. A wrapper body, a `null`, or
 * a coord error envelope all pass `typeof body === "object"`, so `question`
 * became a TRUTHY object with every field `undefined` — which renders an empty
 * question heading above a LIVE composer, because `responded_at` is undefined
 * so `answered` is false. An operator can then submit an answer to a question
 * they were never shown.
 *
 * Both fields are required: `question_id` is the identity the composer posts
 * against, and `question` is the text the operator is answering. A body
 * missing either is not something to render a composer on top of.
 */
function extractQuestion(body: unknown): AgentQuestionRow {
  if (body && typeof body === "object" && !Array.isArray(body)) {
    const row = body as Partial<AgentQuestionRow>;
    if (typeof row.question_id === "string" && typeof row.question === "string") {
      return row as AgentQuestionRow;
    }
  }
  throw new Error(
    "coord answered with something that is not a question record " +
      "(no question id or text)"
  );
}

/**
 * The value, if `text` is one that FIRES the effect and so must be confirmed:
 * proposal `approve` applies a policy edit, gate `met` clears the gate and
 * fires the continuation waiting on it. Compared trimmed and case-insensitively
 * so the fallback composer cannot route around the confirm by typing it —
 * a confirm step that only guards the button is not a guard.
 */
function decisiveValueFor(
  effect: QuestionEffect | null,
  text: string
): "approve" | "met" | null {
  const t = text.trim().toLowerCase();
  if (effect?.kind === "proposal" && t === "approve") return "approve";
  if (effect?.kind === "gate" && t === "met") return "met";
  return null;
}

/**
 * Whether this row's policy void still wants an answer: a record is present
 * (readable, or unreadable but still answerable with "none") and coord holds
 * no answer to it. An ABSENT record has nothing to answer.
 */
function policyVoidOpen(row: AgentQuestionRow): boolean {
  return (
    derivePolicyVoid(row).kind !== "absent" &&
    derivePolicyVoidAnswer(row) === null
  );
}

function normalizeOptions(
  raw: AgentQuestionRow["options"]
): AgentQuestionOption[] {
  if (!raw) return [];
  if (!Array.isArray(raw)) return [];
  return raw.map((entry) => {
    if (typeof entry === "string") return { value: entry, label: entry };
    return entry as AgentQuestionOption;
  });
}

export default function CoordQuestionDetailPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const { user, isCoordAdmin } = useAuth();

  const id = useMemo(() => {
    const raw = params?.id;
    if (!raw) return "";
    return Array.isArray(raw) ? raw[0] : raw;
  }, [params]);

  const [question, setQuestion] = useState<AgentQuestionRow | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  /** The read failed with coord's own 404 — it answered, and the answer was
   *  "no such question". See `httpStatusOf`. Separate from `error` because
   *  the two absences are different facts: coord ANSWERED and holds no such
   *  row, versus coord did not answer at all. Only the second is unknown, and
   *  collapsing them either way misinforms. */
  const [notFound, setNotFound] = useState(false);

  const [selectedOption, setSelectedOption] = useState<string | null>(null);
  const [response, setResponse] = useState("");
  const [submitting, setSubmitting] = useState(false);
  /** The text awaiting the confirm step, or null when no confirm is open.
   *  Proposal "approve" APPLIES a policy edit and gate "met" fires a
   *  continuation, so neither is ever a single click. */
  const [confirmText, setConfirmText] = useState<string | null>(null);
  /** The answer coord just accepted (2xx) on the stay-on-page path, before the
   *  re-read shows it. Locks the composer and the decision buttons exactly as
   *  an answered row does: a second submit of the same text is a double-post
   *  (or a 409), and a failed re-read must not re-open the controls. */
  const [sentAnswer, setSentAnswer] = useState<{
    text: string;
    at: string;
  } | null>(null);
  /** The void block recorded its answer (2xx). The served row may not show it
   *  yet, so `policyVoidOpen` alone would still call the void open. */
  const [voidAnsweredLocally, setVoidAnsweredLocally] = useState(false);

  // Generation guard, for the same reason #1110 put one on each of the three
  // list reads — and here it is not only a rendering concern. App Router keeps
  // this component MOUNTED across an `[id]` change, so navigating A -> B while
  // A's read is slow lands `setQuestion(A)` after B's. The page would then
  // render question A's text under B's id, and a submit posts to `id` — B.
  // The operator answers the wrong agent, having read the wrong question.
  const fetchSeq = useRef(0);
  /** The id on screen, null once this page is gone. A write for question A can
   *  settle after the operator moved on, whether the route re-rendered this
   *  page for B or unmounted it: it must not mark B answered, navigate them
   *  away, or take the generation from B's own read. */
  const currentId = useRef<string | null>(id);
  useEffect(() => {
    currentId.current = id;
    return () => {
      currentId.current = null;
    };
  }, [id]);

  const fetchOne = useCallback(async (): Promise<RereadOutcome> => {
    if (id !== currentId.current) return "superseded";
    const seq = ++fetchSeq.current;
    if (!id) {
      // Bailing here used to skip the `finally`, so `loading` stayed true and
      // the page rendered its skeleton forever — no error, no explanation, and
      // indistinguishable from a read that is merely slow.
      setError("no question id in the route");
      setLoading(false);
      return "failed";
    }
    setNotFound(false);
    try {
      const body = await fetchAgentQuestion(id);
      if (seq !== fetchSeq.current) return "superseded";
      setQuestion(extractQuestion(body));
      setError(null);
      setNotFound(false);
      return "read";
    } catch (e) {
      if (seq !== fetchSeq.current) return "superseded";
      setError(e instanceof Error ? e.message : String(e));
      // A 404 is SOMETHING answering "not found" rather than nothing
      // answering at all - a different fact, and not an unknown. Read off
      // the status FIELD (`httpStatusOf` is anchored): the unanchored probe
      // this replaces scanned the response BODY too, so a 500 whose body
      // echoed a 404 would have shown the calm copy AND suppressed the
      // banner naming the real status.
      setNotFound(httpStatusOf(e) === 404);
      return "failed";
    } finally {
      if (seq === fetchSeq.current) setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    // Drop the previous id's question first: the catch never nulls
    // `question`, so a 404 after a successful load would render the OLD
    // question under the new id — and both arms below sit behind
    // `question === null`, so neither could be reached. `fetchOne` keys on
    // `id`, and this route does not poll.
    //
    // #1110's rule is that a retained list is STALE-but-real and worth
    // keeping; that rule turns on the retained rows still being about the same
    // thing. Here they are not — a different `[id]` is a different question,
    // and holding A's text under B's id beside a live composer that posts to B
    // is the wrong-question hazard the generation guard exists to close,
    // arriving by the other door.
    setQuestion(null);
    setError(null);
    setNotFound(false);
    setLoading(true);
    // The DRAFT is the third door onto that same hazard, and it stayed open
    // until now. `response` and `selectedOption` are composer state, not read
    // state, so nothing above touched them: a sentence typed for question A —
    // or an option card clicked on A — survived the route change and pre-filled
    // B's composer, which a submit then POSTs to B. The operator sends an
    // answer they wrote about a different question, and neither the generation
    // guard nor the identity check can see it, because both are about which
    // ROW is displayed. A draft belongs to the question it was written for.
    setResponse("");
    setSelectedOption(null);
    // A confirm opened for A must not survive into B and post there.
    setConfirmText(null);
    // Local "already answered" locks belong to the question they were set on.
    setSentAnswer(null);
    setVoidAnsweredLocally(false);
    fetchOne();
  }, [fetchOne]);

  /** POST one answer to the respond door. Shared by the free-text composer
   *  and the effect decision buttons, so both carry the same body shape. */
  const postResponse = useCallback(
    async (text: string) => {
      if (!id || !text.trim() || sentAnswer) return;
      setSubmitting(true);
      try {
        await respondToAgentQuestion(id, {
          response: text.trim(),
          responded_by_operator: user?.email ?? "operator",
        });
        if (id !== currentId.current) {
          toast.success("Response sent to agent");
          return;
        }
        // The policy void below is answered separately. Navigating back to
        // the list while it is still open would put it out of reach, so stay
        // and re-read instead; leave only when nothing is left on this page.
        // Only for someone the block below offers the controls to
        // (`CoordAdminOnly` reads the same flag); it holds nobody else.
        if (
          isCoordAdmin &&
          question &&
          policyVoidOpen(question) &&
          !voidAnsweredLocally
        ) {
          // Lock the composer now, not when the re-read lands: `finally`
          // re-enables `submitting`, and the sent text would otherwise sit in
          // a live composer one click from a double-post.
          setSentAnswer({ text: text.trim(), at: new Date().toISOString() });
          setResponse("");
          setSelectedOption(null);
          toast.success(
            "Response sent to agent — the policy void below is still open"
          );
          void fetchOne();
          return;
        }
        toast.success("Response sent to agent");
        router.push("/admin/coord/questions");
      } catch (e) {
        toast.error(
          e instanceof Error ? e.message : "Failed to submit response"
        );
      } finally {
        setSubmitting(false);
      }
    },
    [
      id,
      user?.email,
      isCoordAdmin,
      router,
      question,
      fetchOne,
      sentAnswer,
      voidAnsweredLocally,
    ]
  );

  // The effect below resets `question` on an `[id]` change, but an effect
  // is PASSIVE: React commits the render that ran with the new `id` and the
  // OLD `question` before it fires. That frame paints question A's text,
  // options and LIVE composer under breadcrumb B - and a submit posts to
  // `id`, which is B. The generation guard closes the async door onto that
  // hazard; this closes the synchronous one, at render time, where effect
  // ordering cannot reach it. Coord returns a canonical lowercase uuid
  // while the route id is whatever was pasted, so compare case-insensitively.
  const identityMismatch =
    question !== null &&
    question.question_id.toLowerCase() !== id.toLowerCase();
  const shown = identityMismatch ? null : question;
  // A mismatch is not "nothing to show" - it is "the read for THIS id has
  // not landed yet", the same state as loading. It must not fall through to
  // an absence claim about B derived from A's completed read.
  const pending = loading || identityMismatch;

  const options = normalizeOptions(shown?.options ?? null);
  // The decision this row mirrors, if any — the same derivation the inbox row
  // renders. `decisions` non-null means coord routes the answer through the
  // effect's own core and accepts only these values.
  const effect = deriveQuestionEffect(shown ?? {});
  // Buttons only for values the row's OWN options list; any disagreement
  // between this build's vocabulary and the row falls back to the composer
  // (`decisionMismatch`) rather than POSTing a value coord may not accept.
  const { decisions, mismatch: decisionMismatch } = effectDecisionsFor(
    effect,
    shown?.options ?? null
  );
  /** Submit `text`, through the confirm step when it is a decisive value —
   *  shared by the decision buttons and the fallback composer. */
  const submitAnswer = (text: string) => {
    const decisive = decisiveValueFor(effect, text);
    if (decisive) {
      // Stage the CANONICAL value (`approve` / `met`), not the operator's
      // casing or padding — it is what coord's effect core matches on.
      setConfirmText(decisive);
      return;
    }
    void postResponse(text);
  };
  const confirmKind = confirmText ? decisiveValueFor(effect, confirmText) : null;
  // R3 — the SAME derivation the inbox renders, so the two surfaces cannot
  // disagree about whether an agent is stopped on this question. `question`
  // may be null while the first read is in flight; the block that consumes
  // this only renders once it is not.
  const status = deriveQuestionStatus(shown ?? {});
  const forkShape = deriveQuestionForkShape(shown ?? {});
  /**
   * The page's terminal predicate must MATCH the derivation above, kind for
   * kind — three-valued, not two.
   *
   * `deriveQuestionStatus` became three-valued when plan
   * `2026-09-20-a-pending-operator-question-outlives-the-condition-that-motivated-it`
   * added `withdrawn`, and this page is its second caller. A bare
   * `Boolean(shown?.responded_at)` is false for a withdrawn row — whose
   * `responded_at` stays NULL — so the badge read "withdrawn" while the page
   * below it rendered the "Respond" heading, a live `<Textarea>`, an enabled
   * "Send response" button and enabled option cards. The operator was invited
   * to answer a question nobody is waiting on, and the POST to
   * `/agent-questions/{id}/respond` is one coord's answer door will refuse
   * once the sibling PR ships it.
   *
   * That is the hazard class this module's docstring already names for the
   * unreadable-200 case: never a live composer over a row we cannot, or must
   * not, answer. `QuestionRow` computes exactly these three, and suppresses
   * its "the response composer lives on the detail page" hint for a terminal
   * row — so the inbox was already treating a withdrawn question as
   * composer-less and then linking here.
   *
   * So they are read OFF `status.kind`, which already holds the classification
   * by construction, rather than re-derived from `shown?.withdrawn_at` /
   * `shown?.responded_at`. Re-deriving is what produced the defect above: a
   * boolean over a raw column is a second, unaudited copy of a decision the
   * derivation has already made, and `tsc` cannot see the two disagree.
   * Terminality in particular is membership in `QUESTION_TERMINAL_KINDS`, the
   * audited table beside the attention and badge tables — a sixth kind is then
   * a recorded decision there, not an inference re-made in both surfaces.
   *
   * Behaviour is unchanged for `shown === null`: `deriveQuestionStatus({})`
   * yields `pending`, which is in neither branch and not terminal, exactly as
   * the three booleans did.
   */
  const withdrawn = status.kind === "withdrawn";
  // Withdrawn wins, for the same reason `deriveQuestionStatus` tests it first:
  // the two stamps should never coexist, and if they do, the console can
  // explain the withdrawal record and cannot reconcile the response. That
  // precedence now lives in ONE place — the derivation — instead of being
  // re-stated as `!withdrawn && …` here.
  const answered = status.kind === "answered";
  /** Either terminal state: nobody is waiting, and nothing may be composed.
   *  An answer coord accepted that the re-read has not shown yet counts too —
   *  see `sentAnswer`. */
  const terminal = QUESTION_TERMINAL_KINDS.has(status.kind) || sentAnswer !== null;
  /** Render the recorded-response slot: served, or just sent. */
  const showAnswer = answered || (!withdrawn && sentAnswer !== null);

  /** The fallback free-text composer. */
  const composer = (
    <>
      <Textarea
        rows={5}
        placeholder="Type a response, or click an option above to seed it."
        value={response}
        onChange={(e) => {
          setResponse(e.target.value);
          setSelectedOption(null);
        }}
        data-testid="coord-question-response-textarea"
      />
      <div className="flex items-center gap-2">
        <Button
          onClick={() => submitAnswer(response)}
          disabled={submitting || !response.trim()}
          data-testid="coord-question-submit"
        >
          {submitting ? "Sending..." : "Send response"}
        </Button>
        <span className="text-xs text-muted-foreground">
          responding as {user?.email ?? "(unknown operator)"}
        </span>
      </div>
    </>
  );
  /** Shown to a non-admin in place of any control that answers an effect row
   *  — the server refuses a non-admin's answer to one (403). */
  const effectAdminNotice = (
    <div data-testid="coord-question-effect-admin-only">
      <ReadOnlyNotice label="Requires tenant admin — deciding this clears a gate or applies a policy edit." />
    </div>
  );

  return (
    <div
      className="p-3 sm:p-6 space-y-4 max-w-4xl mx-auto"
      data-testid="coord-question-detail-page"
    >
      <div className="flex items-center gap-2">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => router.push("/admin/coord/questions")}
          data-testid="coord-question-back-btn"
        >
          <ArrowLeft className="h-3.5 w-3.5 mr-1" />
          Questions
        </Button>
        <span className="text-muted-foreground">/</span>
        <span className="font-mono text-xs">{id}</span>
      </div>

      {error && !notFound && (
        <p className="text-sm text-destructive">Failed to load: {error}</p>
      )}

      {pending && !shown ? (
        <Skeleton className="h-32 w-full" />
      ) : shown ? (
        <>
          {/* R9/R4 — the meta block is one bordered strip, not a Card with a
              header. `rowAccentProps` gives an unanswered question the same
              red left edge it carries in the inbox, so the two surfaces agree
              at a glance about whether an agent is stopped — and declares that
              attention in `data-attention`, so a style rule can check the
              agreement rather than a reader having to. */}
          <div
            data-testid="coord-question-meta"
            {...rowAccentProps(
              status,
              "rounded-lg border border-border bg-card/30 px-4 py-3 space-y-2"
            )}
          >
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge status={status} palette={QUESTION_STATUS_PALETTE} />
              <QuestionEffectChip effect={effect} linked />
              {shown.plan_phase && (
                <Badge variant="outline">{shown.plan_phase}</Badge>
              )}
              {shown.created_at && (
                <RowTime at={shown.created_at} verb="Posted" />
              )}
            </div>
            <p className="text-base font-medium">{shown.question}</p>
            {forkShape.kind === "fork" && (
              <div
                data-testid="coord-question-recommendation"
                className="text-sm space-y-1"
              >
                <p>
                  <span className="text-muted-foreground">Recommended: </span>
                  {forkShape.recommendation}
                </p>
                {forkShape.ifOverturned && (
                  <p>
                    <span className="text-muted-foreground">
                      If overturned:{" "}
                    </span>
                    {forkShape.ifOverturned}
                  </p>
                )}
              </div>
            )}
            {(forkShape.kind === "open" || forkShape.kind === "unknown") && (
              <p
                data-testid="coord-question-no-recommendation"
                className="text-sm text-muted-foreground"
              >
                {forkShape.kind === "unknown"
                  ? `Recommendation ${NEEDS_UNREADABLE_WORDS}`
                  : effect?.kind === "gate"
                    ? "Approval — no recommendation"
                    : "Open question — no recommendation"}
              </p>
            )}
            {/* R8 — the raw coord ids live at the bottom, muted and mono, not
                beside the question they are support material for. */}
            <div className="flex flex-wrap gap-x-3 font-mono text-[10px] text-muted-foreground/60 break-all">
              {shown.agent_id && <span>agent {shown.agent_id}</span>}
              {shown.agent_session_id && (
                <span>session {shown.agent_session_id}</span>
              )}
              {shown.device_id && <span>device {shown.device_id}</span>}
            </div>
          </div>

          {shown.context && (
            /* R7 — supporting material collapses. It opens by default because
               you usually need it to answer. A collapse persists for the
               question it was made on and for no other: each question's context
               differs, so hiding one says nothing about the next. Keyed by
               coord's id, not the route's, which may differ in case. The `key`
               is prefixed because `QuestionPolicyVoid` below is a sibling keyed
               by the bare id. */
            <CollapsiblePanel
              key={`context:${shown.question_id}`}
              titleAs="h2"
              className="p-3"
              defaultOpen
              storageKey={`coord-question-context:${shown.question_id}`}
              icon={<FileText className="h-3.5 w-3.5" />}
              title="Context"
              data-testid="coord-question-context"
            >
              <div className="prose prose-sm max-w-none dark:prose-invert">
                <ReactMarkdown remarkPlugins={[remarkGfm]}>
                  {shown.context}
                </ReactMarkdown>
              </div>
            </CollapsiblePanel>
          )}

          {/* An effect row's options ARE its decision values, rendered as the
              decision buttons below — so the seed-the-composer cards would be
              a second, weaker control for the same act. */}
          {options.length > 0 && !decisions && (
            <section
              data-testid="coord-question-options"
              className="space-y-2"
            >
              <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider">
                Suggested options
              </h2>
              <div className="grid gap-2 sm:grid-cols-2">
                  {options.map((opt, i) => {
                    const value =
                      opt.value ??
                      opt.label ??
                      `option-${i}`;
                    const isSelected = selectedOption === value;
                    return (
                      <button
                        type="button"
                        key={`${value}-${i}`}
                        data-testid="coord-question-option-card"
                        // `terminal`, not `answered`: a withdrawn row is not
                        // answerable either, and seeding a composer that must
                        // not submit is the same invitation by another route.
                        disabled={terminal}
                        onClick={() => {
                          setSelectedOption(value);
                          setResponse(value);
                        }}
                        className={cn(
                          "text-left border rounded-md p-3 transition-colors",
                          "hover:bg-muted",
                          isSelected
                            ? "border-primary bg-primary/5"
                            : "border-border",
                          terminal && "opacity-60 cursor-not-allowed"
                        )}
                      >
                        <div className="text-sm font-medium">
                          {opt.label ?? opt.value ?? value}
                        </div>
                        {opt.description && (
                          <div className="text-xs text-muted-foreground mt-1">
                            {opt.description}
                          </div>
                        )}
                      </button>
                    );
                  })}
              </div>
            </section>
          )}

          <section
            data-testid="coord-question-respond"
            className="space-y-3 rounded-lg border border-border bg-card/30 px-4 py-3"
          >
            <h2 className="flex items-center gap-2 text-sm font-semibold text-muted-foreground uppercase tracking-wider">
              <Inbox className="h-4 w-4" />
              {withdrawn
                ? "Withdrawal record"
                : showAnswer
                  ? "Recorded response"
                  : "Respond"}
            </h2>
              {withdrawn ? (
                /* The retirement record, in the slot an answered row uses for
                   its response — the SAME component the inbox row renders, so
                   the two surfaces cannot drift about what a withdrawal looks
                   like or about what an absent reason means. */
                <QuestionWithdrawalRecord
                  question={shown}
                  testId="coord-question-withdrawal-detail"
                  className="text-sm"
                />
              ) : showAnswer ? (
                answered ? (
                  <>
                    <p className="text-sm whitespace-pre-wrap">
                      {shown.response}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      answered{" "}
                      {formatRelative(shown.responded_at ?? undefined)}
                      {shown.responded_by_operator
                        ? ` by ${shown.responded_by_operator}`
                        : ""}
                    </p>
                  </>
                ) : (
                  <div data-testid="coord-question-sent-answer">
                    <p className="text-sm whitespace-pre-wrap">
                      {sentAnswer?.text}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      sent {formatRelative(sentAnswer?.at)} — coord accepted
                      it; the recorded response shows once the question is
                      re-read.
                    </p>
                  </div>
                )
              ) : decisions ? (
                <div className="space-y-2">
                  {effect?.kind === "proposal" && effect.href && (
                    <p className="text-sm">
                      <Link
                        href={effect.href}
                        className="underline underline-offset-2"
                        data-testid="coord-question-effect-review-link"
                      >
                        Open proposal to review the diff
                      </Link>
                      <span className="text-muted-foreground">
                        {" "}
                        — approving applies it as written.
                      </span>
                    </p>
                  )}
                  {/* The server refuses a non-admin's answer to an effect row
                      (403); do not offer a Developer a control that will fail. */}
                  <CoordAdminOnly fallback={effectAdminNotice}>
                    <div
                      className="flex flex-wrap items-center gap-2"
                      role="group"
                      aria-label={
                        effect?.kind === "proposal"
                          ? "Decide this proposal"
                          : "Decide this gate"
                      }
                      data-testid="coord-question-effect-decisions"
                    >
                      {decisions.map((d) => (
                        <Button
                          key={d.value}
                          variant={d === decisions[0] ? "default" : "outline"}
                          disabled={submitting}
                          // A decisive value (approve / met) opens the confirm
                          // step instead of posting.
                          onClick={() => submitAnswer(d.value)}
                          data-testid="coord-question-effect-decision"
                          data-decision-value={d.value}
                        >
                          {d.label}
                        </Button>
                      ))}
                    </div>
                  </CoordAdminOnly>
                  <p className="text-xs text-muted-foreground">
                    Decided through the {effect?.label}&apos;s own core
                    {effect?.kind === "proposal"
                      ? " — a stale proposal is still refused there"
                      : ""}
                    ; requires tenant admin, and the decision is recorded
                    against your signed-in account by the server.
                  </p>
                </div>
              ) : (
                <>
                  {decisionMismatch && (
                    <p
                      className="text-xs text-muted-foreground"
                      data-testid="coord-question-effect-mismatch"
                    >
                      This row mirrors a {effect?.label}, but its options do
                      not match the decisions this console knows (
                      {effect?.decisions?.map((d) => d.value).join(" / ")}) —
                      answer in free text; coord decides whether it applies.
                    </p>
                  )}
                  {/* An effect row the console cannot route to buttons
                      (clause, unknown kind, option mismatch) is still gated
                      server-side; a Developer gets the same notice, not a
                      composer whose answer will 403. */}
                  {effect ? (
                    <CoordAdminOnly fallback={effectAdminNotice}>
                      {composer}
                    </CoordAdminOnly>
                  ) : (
                    composer
                  )}
                </>
              )}
            {/* One confirm step for both entry points — the decision buttons
                and the fallback composer — so typing the value cannot skip it. */}
            <ConfirmDestructiveDialog
              open={confirmKind !== null}
              onOpenChange={(open) => {
                if (!open) setConfirmText(null);
              }}
              title={
                confirmKind === "met"
                  ? "Mark this gate met?"
                  : "Approve and apply this policy edit?"
              }
              description={
                confirmKind === "met" ? (
                  <>
                    Marking it met clears the gate through its own core, which
                    fires the continuation waiting on it — work resumes or a
                    session is spawned.
                  </>
                ) : (
                  <>
                    Approving applies the proposed edit to the live policy
                    document through the proposal&apos;s own decision core.
                    Review the diff first if you have not.
                  </>
                )
              }
              confirmLabel={
                confirmKind === "met" ? "Mark met" : "Approve and apply"
              }
              busy={submitting}
              onConfirm={() => {
                const text = confirmText;
                setConfirmText(null);
                if (text) void postResponse(text);
              }}
              testId={
                confirmKind === "met"
                  ? "coord-question-met-confirm"
                  : "coord-question-approve-confirm"
              }
            >
              {confirmKind === "approve" && effect?.href ? (
                <Link
                  href={effect.href}
                  className="underline underline-offset-2"
                  data-testid="coord-question-approve-confirm-review-link"
                >
                  Open proposal to review the diff
                </Link>
              ) : null}
            </ConfirmDestructiveDialog>
          </section>

          {/* The policy void is answered separately from the question, so it
              re-reads the row rather than navigating away. Keyed by id so a
              choice or note staged for one question cannot survive into the
              next. */}
          <QuestionPolicyVoid
            key={shown.question_id}
            question={shown}
            onAnswered={() => {
              if (id === currentId.current) setVoidAnsweredLocally(true);
              return fetchOne();
            }}
            onReread={fetchOne}
          />
        </>
      ) : notFound ? (
        /* Something in the chain ANSWERED. That is a different fact from a
           read that never landed, and flattening it into "unknown" would be
           the opposite over-correction - a stale deep link is the ordinary
           cause and the operator can act on it.

           But the page cannot attribute the status to coord, so it reports
           the fact and names the readings rather than diagnosing one. Coord's
           own lookup filters on tenant as well as id, so a question that
           EXISTS but belongs to another tenant answers exactly like a
           question that does not exist; and a 404 can be raised anywhere in
           the chain - an unmounted operations router, a proxy, a CDN - by
           something that never reached coord at all. This is the framing
           `ComplianceStateNotice` already uses for the same status; two
           surfaces in one feature family must not answer it with different
           confidence. Muted, not destructive: nothing here failed. */
        <p
          className="text-sm text-muted-foreground italic"
          data-testid="coord-question-not-found"
        >
          Not found: question {id} was not returned. Either no such question
          exists for this tenant, or this build does not serve the
          question-detail route, or the request never reached coord. What it is
          not is an error - something answered.
        </p>
      ) : !id ? (
        <p
          className="text-sm text-destructive italic"
          data-testid="coord-question-no-id"
        >
          This page was opened without a question id, so there was nothing to
          look up.
        </p>
      ) : (
        /* The absence claim is made HERE, in words - the last place a failed
           read has to reach, exactly as the style guide's R6 note (added by
           #1110) says. `question` is null for two unrelated reasons, and this
           is the arm where NOTHING answered. Saying "not found" here tells the
           operator the question is gone - the one sentence that makes them
           stop looking - off a read that never landed. Same class as the GREEN
           all-clear #1110 removed from the inbox, one directory down. */
        <p
          className="text-sm text-destructive italic"
          data-testid="coord-question-unreadable"
        >
          Question {id} could not be read, so whether it exists - and whether an
          agent is still stopped on it - is unknown. This is not &ldquo;no such
          question&rdquo;.
        </p>
      )}
    </div>
  );
}
