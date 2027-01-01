"use client";

import { useCallback, useState } from "react";
import {
  Code2,
  ExternalLink,
  Loader2,
  PackageCheck,
  Search,
} from "lucide-react";
import { useUIElement } from "@qontinui/ui-bridge/react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import { UNKNOWN_AMBER } from "@/components/console/statusRow";
import {
  NAVIGATION_ONLY_PROPS,
  OperatorOnly,
  Provenance,
  redactionVerdict,
  useRedactor,
  usePresentationMode,
  usePresentationScopeState,
} from "@/components/presentation";
import { cn } from "@/lib/utils";
import { useDeliveryVerdict } from "../_hooks/useDeliveryVerdict";
import { useTwinWords } from "../_hooks/useTwinWords";
import { deliveryOutcome } from "../_lib/delivery-badge";
import { isRetiredCitation } from "../_lib/delivery-citations";
import { RETAINED_LEAD } from "../_lib/drawer-reading";
import { failureTail } from "../_lib/failure-text";
import { presentedPlanStatus } from "../_lib/twin-plans";
import { summarizeVerdict, syncRead } from "../_lib/verdict-formatter";
import {
  formatRatio,
  formatReadingAge,
  formatStalenessWhenRead,
  readingAge,
} from "../_lib/status-presentation";
import type {
  DeliveryAnchorKind,
  DeliveryComponents,
  DeliveryEnv,
  DeliveryPr,
} from "../_lib/types";
import type { DeliveryOutcome, TwinWords } from "../_lib/words/types";

/**
 * Delivery verdict lookup — the interactive "has this work unit/PR landed?"
 * card (Phase 5 of plan 2026-06-15-twin-delivery-verdict-completion-view).
 *
 * Enter a work-unit slug → the backend proxies coord's parameterized
 * `coord_query_delivery` (the SAME tool an agent calls, force-refreshed
 * server-side), and we render the verdict a human can read: work-unit lifecycle
 * status ⋈ per-PR merge state ⋈ best-effort deploy state, with the credibility
 * envelope + staleness so a stale answer is visibly stale. This is the UI
 * antidote to the stale-local-checkout incident — no one needs to read a local
 * working tree to answer "is it done?".
 *
 * The "plan" vocabulary survives below in exactly one place, deliberately:
 * `anchorPresentation` keys the displayed noun off the verdict's own
 * `anchor_kind`, so a verdict coord still anchors to a plan is still labelled
 * "Plan". That is coord's data speaking, not this card's own vocabulary.
 *
 * In presentation mode (plan `2026-10-23-console-presentation-spaces` D3) the
 * lookup stays live — it is a read, and only changes what is displayed — the
 * envelope carries its source and age, a cited PR's repository and a deploy
 * target render only when they are provably first-party (a PR loses its
 * outbound link otherwise, since the URL names its repository), and the raw
 * JSON is `OperatorOnly`.
 *
 * The verdict stays on screen after it is read, so its staleness, and each
 * deploy observation's, is worded as of that read ("45s stale when read"),
 * and the `Provenance` chip says when that was. A verdict react-query keeps
 * after its latest read failed (a refetch on reconnect) is the last one read:
 * the failure leads, and the verdict is introduced as the last read (style
 * guide R6, §6.5). Its facts name the data's own source "Data source", since
 * the chip's "source:" names who read it: one label, one referent.
 */

/** The badge's colours: red for records that disagree, never for a wait. */
const BADGE_STYLE: Readonly<Record<DeliveryOutcome, string>> = {
  landed: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400",
  closed: "bg-zinc-500/15 text-zinc-600 dark:text-zinc-400",
  "not-landed": "bg-amber-500/15 text-amber-600 dark:text-amber-400",
  "landed-not-recorded": "bg-amber-500/15 text-amber-600 dark:text-amber-400",
  "in-flight": "bg-amber-500/15 text-amber-600 dark:text-amber-400",
  disagreement: "bg-red-500/15 text-red-600 dark:text-red-400",
  diverged: "bg-red-500/15 text-red-600 dark:text-red-400",
  unknown: "bg-sky-500/15 text-sky-600 dark:text-sky-400",
  "not-on-record": "bg-sky-500/15 text-sky-600 dark:text-sky-400",
  unclassified: "bg-zinc-500/15 text-zinc-600 dark:text-zinc-400",
};

/** GitHub PR URL — repo may be bare (`qontinui-runner`) or owner-qualified. */
function prUrl(repo: string, pr: number): string {
  const slug = repo.includes("/") ? repo : `qontinui/${repo}`;
  return `https://github.com/${slug}/pull/${pr}`;
}

/**
 * Resolve how to present the work anchor, generic over plan vs work-unit.
 * Coord's delivery verdict generalized off the plan vocabulary: a verdict may
 * now anchor to a generic work-unit (`anchor_kind === "work_unit"`, with
 * `plan_id` null and `work_unit_id` populated) instead of a plan. We never
 * crash on a null `plan_id` and key the noun + identifier off `anchor_kind`,
 * not a hard-coded vocabulary word.
 *
 * With no slug the operator sees coord's internal id instead; presentation
 * mode shows a dash, since that id is an internal identifier an evaluator is
 * never shown (D3.3). The slug itself is the one the presenter typed.
 */
function anchorPresentation(
  components: DeliveryComponents | undefined,
  presenting: boolean,
  { delivery: words }: TwinWords
): {
  noun: string;
  statusLabel: string;
  /** The opaque identifier to show (slug, work-unit id, or "—"). */
  identifier: string;
} {
  const kind: DeliveryAnchorKind = components?.anchor_kind ?? "plan";
  const slug = components?.slug ?? null;
  const internalId = presenting
    ? null
    : kind === "work_unit"
      ? (components?.work_unit_id ?? null)
      : (components?.plan_id ?? null);
  return {
    noun: words.anchor(kind),
    statusLabel: words.statusLabel(kind),
    identifier: slug ?? internalId ?? "—",
  };
}

/**
 * How the card words coord's work-unit status: verbatim for the operator; in
 * presentation mode a word from the console's fixed vocabulary, since the
 * status is opaque text a tenant can write anything into (D3.3) — the same
 * rule the Twin map's plan badges follow (`presentedPlanStatus`).
 */
function unitStatusWord(
  presenting: boolean,
  words: TwinWords
): ((status: string) => string) | undefined {
  return presenting
    ? (status) => presentedPlanStatus({ status }, words).label
    : undefined;
}

// A RETIRED citation: closed, never merged, no land stamp. It reads
// `merged: false` permanently but does NOT block delivery, so the amber
// "unmerged" treatment would contradict the verdict beside it. Rendered as a
// muted, terminal state instead of a pending one (coord plan
// `2026-08-18-closed-unmerged-citation-pins-shipped-forever`). `retired` is
// resolved by the shared citation reader, which reads BOTH the per-citation
// flag and coord's `terminal_unlanded_prs` list — either may be the only one
// served. A verdict from an older coord build carries neither and falls back to
// the old rendering.
function PrRow({ pr, retired }: { pr: DeliveryPr; retired: boolean }) {
  const merged = pr.merged;
  const { presenting } = usePresentationMode();
  const scope = usePresentationScopeState();
  const redact = useRedactor();
  const { delivery: words } = useTwinWords();
  const stateKey = merged ? "merged" : retired ? "retired" : "unmerged";
  const state = words.citationState[stateKey];
  // A repository name may be a client's: it renders, and keeps its outbound
  // link (whose URL names it), only when the lens can clear it.
  const repoShown =
    !presenting ||
    redactionVerdict({ text: pr.repo, repo: pr.repo }, scope).show;
  const dotClass = merged
    ? "bg-emerald-500"
    : retired
      ? "bg-muted-foreground/50"
      : "bg-amber-500";
  return (
    <li className="flex items-center justify-between gap-2 py-1 text-sm">
      <span className="flex min-w-0 items-center gap-2">
        <span className={`size-2 shrink-0 rounded-full ${dotClass}`} />
        <span
          className="truncate font-mono text-xs"
          data-testid="delivery-pr-repo"
        >
          {redact({
            text: pr.repo,
            repo: pr.repo,
            descriptor: { kind: "Repository", status: state },
          })}
        </span>
        {pr.pr === null ? (
          <span className="text-xs text-muted-foreground">
            {words.noNumber}
          </span>
        ) : repoShown ? (
          <a
            href={prUrl(pr.repo, pr.pr)}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-0.5 text-xs text-primary hover:underline"
          >
            #{pr.pr}
            <ExternalLink className="size-3" />
          </a>
        ) : (
          <span className="text-xs text-muted-foreground">#{pr.pr}</span>
        )}
      </span>
      <span
        className={`shrink-0 text-xs font-medium ${
          merged
            ? "text-emerald-600 dark:text-emerald-400"
            : retired
              ? "text-muted-foreground"
              : "text-amber-600 dark:text-amber-400"
        }`}
        title={retired ? words.retiredTitle : undefined}
      >
        {state}
      </span>
    </li>
  );
}

function EnvRow({ env }: { env: DeliveryEnv }) {
  const synced = syncRead(env.in_sync, env.drift_class, env.deployed_sha);
  const redact = useRedactor();
  const words = useTwinWords();
  // A deploy target may be named for a client, so — like a cited PR's
  // repository — it renders only when the lens can clear it against the
  // repository it deploys (D3.3); otherwise its descriptor does.
  const target = env.target
    ? redact({
        text: env.target,
        repo: env.repo,
        descriptor: {
          kind: words.delivery.targetKind,
          status: words.delivery.targetState(synced),
        },
      })
    : null;
  return (
    <li className="flex items-center justify-between gap-2 py-1 text-sm">
      <span className="flex min-w-0 items-center gap-2">
        <span
          data-testid="delivery-env-dot"
          className={cn(
            "size-2 shrink-0 rounded-full",
            synced === null
              ? `border ${UNKNOWN_AMBER}`
              : synced
                ? "bg-emerald-500"
                : "bg-amber-500"
          )}
        />
        <span
          className="truncate font-mono text-xs"
          data-testid="delivery-env-target"
        >
          {words.delivery.surface(env.surface)}
          {target ? ` · ${target}` : ""}
        </span>
      </span>
      <span className="shrink-0 text-xs text-muted-foreground">
        {words.delivery.targetClass(env.drift_class, synced)}
        {env.observed_age_seconds !== null
          ? ` · ${formatStalenessWhenRead(env.observed_age_seconds, words)}`
          : ""}
      </span>
    </li>
  );
}

export function DeliveryVerdictCard() {
  const { presenting } = usePresentationMode();
  const words = useTwinWords();
  const [input, setInput] = useState("");
  const [submitted, setSubmitted] = useState("");
  const [showRaw, setShowRaw] = useState(false);

  const { data, isLoading, isError, error, isFetching, dataUpdatedAt } =
    useDeliveryVerdict(submitted);

  const handleSubmit = useCallback(() => {
    const slug = input.trim();
    if (!slug) return;
    setShowRaw(false);
    setSubmitted(slug);
  }, [input]);

  // UI Bridge: stable ids for the lookup controls (automation + spec-checks),
  // mirroring the matrix cells / AskTheTwin instrumentation (web#617).
  const { ref: inputRef } = useUIElement({
    id: "digital-twin-delivery-input",
    label: "Delivery verdict — work-unit slug",
    type: "input",
  });
  const { ref: submitRef } = useUIElement({
    id: "digital-twin-delivery-submit",
    label: "Delivery verdict — look up",
    type: "button",
  });

  const verdict = data?.verdict;
  const components = (verdict?.components ?? undefined) as
    | DeliveryComponents
    | undefined;
  const statusWord = unitStatusWord(presenting, words);
  const outcome = verdict ? deliveryOutcome(verdict) : null;
  const prs = components?.prs ?? [];
  const envs = components?.deployed_envs ?? [];
  // Why an empty list was not read. An empty list with no reason is not proof
  // that nothing runs: a failed read can return one too.
  const envsUnread =
    components?.staleness_inputs?.deploy_overlay_unavailable_reason ||
    components?.error ||
    null;
  const anchor = anchorPresentation(components, presenting, words);
  const unitStatus =
    components?.status === undefined || components.status === null
      ? "—"
      : statusWord
        ? statusWord(components.status)
        : components.status;
  const summary =
    verdict && outcome
      ? summarizeVerdict(
          "delivery",
          verdict,
          { statusWord, opening: words.delivery.sentence(outcome) },
          words
        )
      : null;
  const subclass = verdict?.drift_subclass
    ? words.delivery.subclass(verdict.drift_subclass)
    : null;
  const labels = words.verdict.facts;

  return (
    <section className="rounded-lg border border-border bg-card p-4">
      <h2 className="mb-1 flex items-center gap-2 text-sm font-semibold">
        <PackageCheck className="size-4" /> {words.delivery.heading}
      </h2>
      <p className="mb-3 text-xs text-muted-foreground">
        {words.delivery.intro}
      </p>

      <div className="flex items-center gap-2">
        <Input
          ref={inputRef}
          {...NAVIGATION_ONLY_PROPS}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              handleSubmit();
            }
          }}
          placeholder="e.g. 2026-06-13-approach-d-conductor-engine"
          className="flex-1 font-mono text-xs"
          spellCheck={false}
        />
        <Button
          ref={submitRef}
          {...NAVIGATION_ONLY_PROPS}
          onClick={handleSubmit}
          disabled={!input.trim() || isFetching}
          className="gap-1.5"
        >
          {isFetching ? (
            <Loader2 className="size-4 animate-spin" />
          ) : (
            <Search className="size-4" />
          )}
          Look up
        </Button>
      </div>

      {isLoading && (
        <p className="mt-3 flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" /> {words.delivery.loading}
        </p>
      )}

      {isError && (
        <p
          data-testid="delivery-verdict-error"
          className="mt-3 text-sm text-muted-foreground"
        >
          {/* The message quotes the upstream body: the operator's alone. */}
          {words.delivery.failed(failureTail(error, presenting))}
        </p>
      )}

      {verdict && outcome && summary && (
        <div className="mt-4 space-y-3 text-sm">
          {isError && (
            // React-query keeps the verdict when a refetch fails: the
            // failure above leads, and this is the last verdict read.
            <p
              data-testid="delivery-verdict-retained"
              className="text-xs font-medium text-muted-foreground"
            >
              {RETAINED_LEAD}
            </p>
          )}
          <div
            data-testid="delivery-verdict-envelope"
            className="flex items-center gap-2"
          >
            <span
              className={`rounded-full px-2 py-0.5 text-xs font-semibold ${BADGE_STYLE[outcome]}`}
            >
              {words.delivery.badge(outcome, verdict.drift_class)}
            </span>
            {subclass !== null && (
              <span className="font-mono text-xs text-muted-foreground">
                {subclass}
              </span>
            )}
            {/* At a coverage of 0 the answer does not settle whether it
                landed, so an age would date only what was read. */}
            <span className="ml-auto text-xs text-muted-foreground">
              {presenting && verdict.coverage === 0
                ? null
                : formatStalenessWhenRead(verdict.staleness_seconds, words)}
            </span>
            <Provenance
              source={words.sources.delivery}
              asOf={dataUpdatedAt > 0 ? dataUpdatedAt : null}
            />
          </div>

          <p>{summary.prose}</p>

          {prs.length > 0 && (
            <div>
              <p className="mb-1 text-xs font-semibold text-muted-foreground">
                {words.delivery.citationsHeading}
              </p>
              <ul className="rounded-md border border-border bg-muted/30 px-3 py-1">
                {prs.map((pr, i) => (
                  <PrRow
                    key={`${pr.repo}-${pr.pr ?? i}`}
                    pr={pr}
                    retired={isRetiredCitation(pr, components)}
                  />
                ))}
              </ul>
            </div>
          )}

          <div data-testid="delivery-envs">
            <p className="mb-1 text-xs font-semibold text-muted-foreground">
              {words.delivery.deployHeading}
            </p>
            {envs.length > 0 ? (
              <ul className="rounded-md border border-border bg-muted/30 px-3 py-1">
                {envs.map((env, i) => (
                  <EnvRow key={`${env.surface}-${env.target}-${i}`} env={env} />
                ))}
              </ul>
            ) : (
              <p className="text-xs text-muted-foreground">
                {envsUnread
                  ? words.delivery.deployUnread(envsUnread)
                  : words.delivery.deployNoneListed}
              </p>
            )}
          </div>

          <Separator />
          <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
            <Fact
              label={anchor.noun}
              value={anchor.identifier}
              data-testid="delivery-work-name"
            />
            <Fact label={anchor.statusLabel} value={unitStatus} />
            <Fact
              label={words.delivery.registered}
              value={
                components?.registered === undefined
                  ? "—"
                  : components.registered
                    ? "yes"
                    : "no"
              }
            />
            <Fact label="Coverage" value={formatRatio(verdict.coverage)} />
            <Fact
              label={labels.credibility}
              value={words.reading.trustFact(
                formatRatio(verdict.credibility),
                verdict.coverage
              )}
            />
            <Fact
              label={labels.age}
              value={words.reading.ageFact(
                formatReadingAge(
                  readingAge(verdict.staleness_seconds, "verdict_wrapper"),
                  words
                ),
                verdict.coverage
              )}
            />
            {/* "Data source", not "Source": beside the provenance chip,
                whose own "source:" names who read it, one label names one
                thing. */}
            {labels.source !== null && (
              <Fact label={labels.source} value={verdict.provenance ?? "—"} />
            )}
          </dl>

          <OperatorOnly>
            <div className="flex items-center justify-between">
              <span className="text-[11px] text-muted-foreground">
                The exact JSON an AI agent receives from{" "}
                <code>{data?.tool ?? "coord_query_delivery"}</code>.
              </span>
              <ShowRawToggle
                showRaw={showRaw}
                onToggle={() => setShowRaw((v) => !v)}
              />
            </div>
            {showRaw && (
              <pre className="max-h-72 overflow-auto rounded-md border border-border bg-muted/50 p-3 text-[11px] leading-relaxed">
                {JSON.stringify(verdict, null, 2)}
              </pre>
            )}
          </OperatorOnly>
        </div>
      )}
    </section>
  );
}

/**
 * The raw-data toggle, registering its UI Bridge id where it renders and only
 * while it does: it shows only beside a verdict, and only to the operator.
 * A registration with no element on screen is one the SDK polls the DOM for
 * (`useUIElement`'s `pollForTaggedElement`), and unmounting does not stop the
 * poll (`SubspaceDetailActions.tsx` says the same of the drawer's buttons).
 */
function ShowRawToggle({
  showRaw,
  onToggle,
}: {
  showRaw: boolean;
  onToggle: () => void;
}) {
  const { ref } = useUIElement({
    id: "digital-twin-delivery-show-raw",
    label: "Delivery verdict — toggle raw data",
    type: "button",
  });
  return (
    <Button
      ref={ref}
      variant="ghost"
      size="sm"
      className="h-7 gap-1.5 text-xs"
      onClick={onToggle}
    >
      <Code2 className="size-3.5" />
      {showRaw ? "Hide raw data" : "Show raw data"}
    </Button>
  );
}

function Fact({
  label,
  value,
  "data-testid": testId,
}: {
  label: string;
  value: string;
  /** On the value, not the label. */
  "data-testid"?: string;
}) {
  return (
    <div className="flex items-baseline justify-between gap-2">
      <dt className="text-muted-foreground">{label}</dt>
      <dd data-testid={testId} className="truncate text-right font-medium">
        {value}
      </dd>
    </div>
  );
}
