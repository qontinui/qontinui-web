"use client";

// ============================================================================
// CiRepoStrip — per-repo CI health, on the Train tab's repo axis.
// ============================================================================
//
// Was `CiStatusPanel`, a `<CollapsiblePanel>` mounted directly on
// `/admin/coord/pipeline` under the hero. The 2026-09-19 redesign moved it
// here for three reasons, all of which were defects rather than preferences:
//
//  1. **Wrong axis.** Every other thing on that page is one row per PR. This
//     is one row per REPO, and it sat in the same vertical stack with no
//     signal that the list had changed what a row means. The pipeline already
//     HAS a repo-axis view — the Train tab (`MergeTrainActivity`, row per
//     repo, with pause reasons) — and "can this repo land anything at all?"
//     is a pause reason, not a footnote.
//
//  2. **Duplicated its own headline.** `main_verdict === "red"` is a
//     whole-repo condition: PRs read main-red, and candidates rebased onto a
//     red main generally fail CI until the fix lands. It is not a land
//     freeze: a candidate whose own rebased CI is green can still land.
//     `RedMainBanner` is mounted in the coord LAYOUT (`layout.tsx`) and
//     says so, loudly, on every console route, with who holds the fix.
//     Re-stating it as a muted chip below the fold is strictly worse than
//     not re-stating it.
//
//  3. **It polled while collapsed** — the live R7 violation the style guide
//     describes at `lands/page.tsx`. `useCiStatusStream()` was called in
//     `CiStatusPanel` ABOVE its own `<CollapsiblePanel>`, so the REST seed,
//     the WebSocket and the polling fallback ran for every visitor to the
//     pipeline page whether or not they ever opened it. The stream is owned
//     by this component now and this component mounts only while the Train
//     tab is the visible one, so the cost is paid by the people reading it.
//
// What is unique to this surface and therefore came along: the per-repo main
// verdict for repos that are NOT red (a roster, not an alarm), the open-PR
// check aggregate, and `Notify when green` — the only action anywhere that
// arms a SHA-keyed `CiGreen` gate on a repo's main tip.
//
// R2 ("one record = one line"): each repo is a single flex row. The previous
// form stacked the repo name over a second line of badges, which is the
// wrapped-row shape R2 forbids — a list whose rows change height cannot be
// skimmed.

import { useCallback, useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  ExternalLink,
  GitPullRequest,
} from "lucide-react";
import {
  ATTENTION_DOT_CLASS,
  AUTHOR_DOT_RING,
  StatusBadge,
} from "@/components/console/statusRow";
import {
  CI_VERDICT_PALETTE,
  MAIN_VERDICT_WORDING,
  RED_MAIN_CANDIDATE_LANDS,
  ciVerdictRowStatus,
  unknownVerdictReason,
} from "./ciVerdictStatus";
import { createLogger } from "@/lib/logger";
import { httpBodyOf, httpStatusOf } from "@/components/admin/coord/httpStatus";
import { armNotifyWhenGreen } from "@/lib/api/operations/ciStatus";
import { useCiStatusStream } from "./useCiStatusStream";
import type { RepoCiRow } from "./types";

const log = createLogger("CiRepoStrip");

// ----------------------------------------------------------------------------
// Status classification (frontend-derived five-tone dot)
//
// The backend `main_verdict` (see `MainCiVerdict`) has no in-flight state.
// `amber` (drawn in-flight yellow) is a *frontend* tone derived from
// open-PR-check counts on a green main: "main is fine but a PR has CI in
// flight." Per the plan, the dot is:
//   red        — main is red OR any open-PR check failed (most urgent wins)
//   deploy_red — main is green FOR MERGING but a push-only deploy workflow is
//                red (coord's `deploy_red` verdict, plan
//                `2026-09-13-a-push-only-deploy-workflow-reds-main-and-no-pr-can-clear-it`
//                Phase 2). Red family, because nothing clears it but a fix (R3:
//                amber promises it will clear itself, and this will not), but
//                drawn as a hollow ring so it cannot be mistaken for a red main.
//   unknown    — any other main, neither green nor red (coord's `unknown`, no
//                baseline, a token this build has no words for): the amber
//                floor, from the verdict's own attention, whatever the open
//                PRs are doing
//   amber      — main is green but an open-PR check is still pending
//   green      — main is green AND no open-PR failures (and nothing pending)
// ----------------------------------------------------------------------------

type DotTone = "green" | "amber" | "red" | "deploy_red" | "unknown";

/**
 * The dot's words for the two verdicts that need a sentence. Both come from
 * `ciVerdictStatus`'s one wording table, which the verdict badge and the CI
 * dashboard's verdict cell read too.
 *
 * Coord renders `deploy_red` only for a workflow it has PROVEN push-only from
 * a fresh mirror, so that verdict is itself coord's statement that the merge
 * gate does not count it; while the proof is missing the same failure reads
 * `red`. Whether it still counts toward main-red RIGHT NOW is the
 * `deploy_red:<repo>` alert's `detail.blocks_merging`, which `RedMainBanner`
 * words.
 */
const DEPLOY_RED_DOT_LABEL = `Deploy red: ${MAIN_VERDICT_WORDING.deploy_red.reason}`;

const VACUOUS_DOT_LABEL = `No main baseline: ${MAIN_VERDICT_WORDING.vacuously_green.reason}`;

/** The strip's one line about a red main: what it does, never a land freeze. */
const RED_MAIN_HEADER = `a red main: PRs read main-red; ${RED_MAIN_CANDIDATE_LANDS}`;

/** coord's own `unknown`, the one case where there is truly no verdict. */
const NO_VERDICT_DOT_LABEL = "No CI verdict yet for main";

function deriveDotTone(row: RepoCiRow): DotTone {
  const { main_verdict, open_pr_checks } = row;
  // Red dominates: an actual failure (main or any open PR) is the headline.
  if (main_verdict === "red" || open_pr_checks.failure > 0) {
    return "red";
  }
  // A red deploy outranks in-flight PR checks: it will not clear by waiting.
  if (main_verdict === "deploy_red") {
    return "deploy_red";
  }
  // Anything but a green main is the ignorance floor here (coord's `unknown`,
  // no baseline, a token this build has no words for: all `waiting`), whatever
  // the open PRs are doing, so the dot states the badge's attention and never
  // the in-flight yellow beside an amber badge. Never green by default.
  if (main_verdict !== "green") {
    return "unknown";
  }
  // Amber: main is green, but a PR check is still running.
  if (open_pr_checks.pending > 0) {
    return "amber";
  }
  return "green";
}

/**
 * The dot's fill. Its red and amber come from `statusRow`'s dot table (§4.1:
 * nothing outside that file mints a red or an amber); green and the in-flight
 * yellow are not attention colours.
 */
function dotClass(tone: DotTone, row: RepoCiRow): string {
  switch (tone) {
    case "green":
      return "bg-green-500";
    case "amber":
      return "bg-yellow-500";
    case "red":
      return ATTENTION_DOT_CLASS.author;
    case "deploy_red":
      // Hollow: red family, visibly not the filled dot of a red main.
      return AUTHOR_DOT_RING;
    case "unknown":
      // From the verdict's OWN attention, so the dot and the verdict badge
      // beside it state one attention: the ignorance floor, never calm grey.
      return ATTENTION_DOT_CLASS[
        ciVerdictRowStatus(row.main_verdict).attention
      ];
  }
}

function dotLabel(tone: DotTone, row: RepoCiRow): string {
  switch (tone) {
    case "green":
      return "Main green, no open-PR failures";
    case "amber":
      return `Main green; ${row.open_pr_checks.pending} open-PR check(s) pending`;
    case "red":
      return row.main_verdict === "red"
        ? "Main branch CI is red"
        : `${row.open_pr_checks.failure} open-PR check(s) failing`;
    case "deploy_red":
      return DEPLOY_RED_DOT_LABEL;
    case "unknown": {
      if (row.main_verdict === "vacuously_green") return VACUOUS_DOT_LABEL;
      if (row.main_verdict === "unknown") return NO_VERDICT_DOT_LABEL;
      // A token this build has no words for: coord DID send a verdict, so the
      // dot says what the badge beside it says, from the same wording table.
      return `Main verdict unknown: ${unknownVerdictReason(row.main_verdict)}`;
    }
  }
}

/** GitHub pull-requests page for a repo, filtered to the open queue.
 *  The CI rows carry no PR number, so we link to the repo's open-PR
 *  list (the queue that a red row blocks) rather than inventing a
 *  cross-reference data dependency — see plan Phase 4. The on-page
 *  Merge train card holds the live per-PR state. */
function repoPrQueueHref(repo: string): string {
  return `https://github.com/${repo}/pulls?q=is%3Apr+is%3Aopen`;
}

// ----------------------------------------------------------------------------
// Per-repo row
// ----------------------------------------------------------------------------

/** Transient outcome of a "Notify when green" click, per repo. */
type ArmState =
  | { kind: "idle" }
  | { kind: "arming" }
  | {
      kind: "armed";
      gateId: string;
      /** coord's compose-time verdict; null when it reported none. */
      verdict: string | null;
      reason: string | null;
      warnings: string[];
    }
  | { kind: "error"; message: string };

// ----------------------------------------------------------------------------
// Registration outcome → user-visible tone
//
// A 200 from notify-when-green does NOT mean "you will be notified". coord
// evaluates the CiGreen predicate once at registration and reports the result
// as `initial_verdict`; only `open` is the armed-and-waiting case.
//   cleared       — already green at that SHA; no notification is coming
//                   because there is nothing left to wait for
//   failed /      — terminal or unusable; the gate will never fire
//   misconfigured
// Anything unrecognized (including a null verdict from a coord that does not
// report one) is treated as UNKNOWN, never as success — claiming "armed" on
// absent evidence is exactly the false-success this reporting exists to close.
// ----------------------------------------------------------------------------

type ArmTone = "armed" | "cleared" | "dead" | "unknown";

function armTone(verdict: string | null): ArmTone {
  switch (verdict) {
    case "open":
      return "armed";
    case "cleared":
      return "cleared";
    case "failed":
    case "misconfigured":
      return "dead";
    default:
      return "unknown";
  }
}

/** Short chip text for a settled arm attempt. */
function armToneLabel(tone: ArmTone): string {
  switch (tone) {
    case "armed":
      return "gate armed";
    case "cleared":
      return "already green";
    case "dead":
      return "gate will not fire";
    case "unknown":
      return "gate registered";
  }
}

/** Button text once an arm attempt has settled. */
function armButtonLabel(tone: ArmTone): string {
  switch (tone) {
    case "armed":
      return "Armed";
    case "cleared":
      return "Already green";
    case "dead":
      return "Not armed";
    case "unknown":
      return "Registered";
  }
}

function armToneClass(tone: ArmTone): string {
  switch (tone) {
    case "armed":
      return "text-green-300";
    case "cleared":
      return "text-blue-300";
    case "dead":
      return "text-red-300";
    case "unknown":
      return "text-muted-foreground";
  }
}

/** Tooltip body: coord's reason plus any advisory warnings it returned.
 *  `warnings` already contains coord's `steer` string when one applies. */
function armDetail(
  tone: ArmTone,
  reason: string | null,
  warnings: string[]
): string | null {
  const parts: string[] = [];
  if (tone === "cleared") {
    parts.push("Main was already green at this SHA — nothing to wait for.");
  }
  if (reason) {
    parts.push(reason);
  }
  parts.push(...warnings);
  return parts.length > 0 ? parts.join(" · ") : null;
}

/** Settled-arm chip. Tone follows coord's `initial_verdict`; the tooltip
 *  carries the reason and any advisory warnings. A non-armed outcome is
 *  marked with `data-arm-tone` so a test (and the UI Bridge) can assert
 *  that a gate which will never fire is not shown as a success.
 *
 *  The gate id rides `data-arm-gate-id`, NOT `data-gate-id`: `data-gate-id`
 *  is the console's id for a gate ROW (`GatesTable` / `GateActions` on
 *  `/admin/coord/gates`, and `GatesPanel` before Phase 4 of
 *  `2026-08-25-coord-console-intent-and-devops-sections` deleted it), so a
 *  bare `[data-gate-id=...]` selector must never match this chip. The
 *  namespace is what keeps a gate ROW selector and an ARM chip selector from
 *  colliding — that is still true with one fewer gate surface, and it is why
 *  this note is rewritten rather than removed. */
function ArmOutcomeChip({
  arm,
}: {
  arm: Extract<ArmState, { kind: "armed" }>;
}) {
  const tone = armTone(arm.verdict);
  const detail = armDetail(tone, arm.reason, arm.warnings);
  const Icon = tone === "armed" ? CheckCircle2 : AlertTriangle;

  const chip = (
    <span
      className={`text-xs flex items-center gap-1 ${armToneClass(tone)}`}
      data-arm-tone={tone}
      data-arm-gate-id={arm.gateId}
    >
      <Icon className="h-3 w-3" />
      {armToneLabel(tone)}
    </span>
  );

  if (!detail) return chip;

  return (
    <Tooltip>
      <TooltipTrigger asChild>{chip}</TooltipTrigger>
      <TooltipContent side="top" className="max-w-xs">
        {detail}
      </TooltipContent>
    </Tooltip>
  );
}

function CiStatusRow({ row }: { row: RepoCiRow }) {
  const [arm, setArm] = useState<ArmState>({ kind: "idle" });

  const tone = useMemo(() => deriveDotTone(row), [row]);
  const repoShort = row.repo.includes("/")
    ? row.repo.split("/").slice(1).join("/")
    : row.repo;

  // The "Notify when green" action only makes sense when main is NOT
  // already green, and it needs a concrete head SHA to bind the
  // SHA-keyed CiGreen gate (plan Phase 5).
  //
  // Not on `deploy_red` either, which renders its own disabled button.
  // Coord's CiGreen evaluator reads the LATEST attempt of every check at the
  // pinned head (`pr_check_runs_latest`, then `ci_green_verdict` in coord
  // `gates.rs`): a failure conclusion is terminal there, and a check still in
  // flight holds the gate open. The pinned head is `main_head_sha`, main's
  // CURRENT tip, while coord keeps `deploy_red` until a deploy run COMPLETES
  // (its baselines record completed runs only). So armed now, the gate
  // answers for the deploy only when a deploy run is still running at the
  // tip (normal right after a fix lands); when the failed run is at the tip
  // it fails at once, and when no deploy runs there it follows only the tip's
  // other checks (clearing once they have all completed green, and staying
  // open with none). This row cannot tell which case holds, so the button
  // stays off.
  const deployRed = row.main_verdict === "deploy_red";
  const canArm = row.main_verdict !== "green" && row.main_head_sha !== null;
  const noSha = row.main_head_sha === null;
  // The badge's colour, `✕` and words all come from `ciVerdictStatus`
  // (style guide §4.2): never from the verdict's name, so a red main and a
  // red deploy are painted alike, as on the CI dashboard.
  const verdictStatus = useMemo(
    () => ciVerdictRowStatus(row.main_verdict),
    [row.main_verdict]
  );

  const onArm = useCallback(async () => {
    if (!row.main_head_sha) return;
    setArm({ kind: "arming" });
    try {
      const body = await armNotifyWhenGreen({
        repo: row.repo,
        head_sha: row.main_head_sha,
      });
      const warnings = body.warnings ?? [];
      const verdict = body.initial_verdict ?? null;
      // A registered-but-not-armed gate is the interesting case; log it so the
      // browser console carries the signal even before anyone hovers the chip.
      if (armTone(verdict) !== "armed") {
        log.warn("notify-when-green registered a non-open gate", {
          repo: row.repo,
          gate_id: body.gate_id,
          initial_verdict: verdict,
          initial_verdict_reason: body.initial_verdict_reason ?? null,
          warnings,
        });
      }
      setArm({
        kind: "armed",
        gateId: body.gate_id,
        verdict,
        reason: body.initial_verdict_reason ?? null,
        warnings,
      });
    } catch (err) {
      const status = httpStatusOf(err);
      if (status !== null) {
        log.warn("notify-when-green failed", status, httpBodyOf(err));
        setArm({ kind: "error", message: `HTTP ${status}` });
        return;
      }
      log.warn("notify-when-green threw", err);
      setArm({
        kind: "error",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }, [row.repo, row.main_head_sha]);

  return (
    <div
      className="flex items-center gap-2.5 px-3 py-1.5 border border-border rounded-md bg-card/30 text-sm"
      data-ci-repo={row.repo}
      data-ci-tone={tone}
      data-ci-main-verdict={row.main_verdict}
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <div
            className={`h-2.5 w-2.5 rounded-full shrink-0 ${dotClass(tone, row)}`}
            aria-label={dotLabel(tone, row)}
          />
        </TooltipTrigger>
        <TooltipContent side="top">{dotLabel(tone, row)}</TooltipContent>
      </Tooltip>

      {/* R2: identity, then ONE truncating label that owns the flex. The
          verdict rides the identity line rather than a second row — `main:
          red` is four characters and a colour, not a paragraph. */}
      <span className="font-mono text-sm truncate min-w-0 flex-1">
        {repoShort}
      </span>

      <StatusBadge
        status={verdictStatus}
        palette={CI_VERDICT_PALETTE}
        className="font-mono text-[10px] uppercase tracking-wide shrink-0"
      />

      <span
        className="text-xs text-muted-foreground tabular-nums flex items-center gap-1.5 shrink-0"
        title={`Open-PR checks: ${row.open_pr_checks.success} passed, ${row.open_pr_checks.failure} failed, ${row.open_pr_checks.pending} pending`}
      >
        <span className="text-green-400">{row.open_pr_checks.success}✓</span>
        <span className="text-red-400">{row.open_pr_checks.failure}✗</span>
        <span className="text-yellow-400">{row.open_pr_checks.pending}⋯</span>
      </span>

      {arm.kind === "armed" && <ArmOutcomeChip arm={arm} />}
      {arm.kind === "error" && (
        <span className="text-xs text-red-300 flex items-center gap-1 shrink-0">
          <AlertTriangle className="h-3 w-3" />
          {arm.message}
        </span>
      )}

      {/* Link to the repo's open-PR queue (the work a red row blocks). */}
      <a
        href={repoPrQueueHref(row.repo)}
        target="_blank"
        rel="noopener noreferrer"
        className="text-muted-foreground hover:text-foreground shrink-0"
        aria-label="Open pull requests of this repo on GitHub"
      >
        <GitPullRequest className="h-3.5 w-3.5" />
      </a>

      {/* Deep-link to the GitHub run, when a details URL is known. */}
      {row.latest_details_url && (
        <a
          href={row.latest_details_url}
          target="_blank"
          rel="noopener noreferrer"
          className="text-muted-foreground hover:text-foreground shrink-0"
          aria-label="Open latest GitHub run"
        >
          <ExternalLink className="h-3.5 w-3.5" />
        </a>
      )}

      {/* "Notify when green" — arms a CiGreen gate for main's tip. The ONLY
          action on this surface, so it keeps its full label; every other
          affordance here is an icon. */}
      {noSha ? (
        <Tooltip>
          <TooltipTrigger asChild>
            {/* span wrapper so the tooltip fires on a disabled button. */}
            <span tabIndex={0} className="shrink-0">
              <Button size="sm" variant="outline" disabled>
                <Bell className="h-3.5 w-3.5" />
                Notify
              </Button>
            </span>
          </TooltipTrigger>
          <TooltipContent side="top">
            Waiting for first push to main
          </TooltipContent>
        </Tooltip>
      ) : deployRed ? (
        <Tooltip>
          <TooltipTrigger asChild>
            {/* span wrapper so the tooltip fires on a disabled button. */}
            <span tabIndex={0} className="shrink-0">
              <Button
                size="sm"
                variant="outline"
                disabled
                data-action="notify-when-green"
              >
                <Bell className="h-3.5 w-3.5" />
                Notify when green
              </Button>
            </span>
          </TooltipTrigger>
          <TooltipContent side="top" className="max-w-xs">
            Not available while coord reads the deploy as red: a gate armed now
            follows only the checks at main&apos;s tip. It answers for the
            deploy only if a deploy run is still running there; if the failed
            run is at the tip it fails at once, and if no deploy runs there it
            follows only the tip&apos;s other checks. This row cannot tell
            which.
          </TooltipContent>
        </Tooltip>
      ) : (
        <Button
          size="sm"
          variant="outline"
          className="shrink-0"
          disabled={!canArm || arm.kind === "arming" || arm.kind === "armed"}
          onClick={onArm}
          data-action="notify-when-green"
        >
          <Bell className="h-3.5 w-3.5" />
          {arm.kind === "arming"
            ? "Arming…"
            : arm.kind === "armed"
              ? armButtonLabel(armTone(arm.verdict))
              : "Notify when green"}
        </Button>
      )}
    </div>
  );
}

// ----------------------------------------------------------------------------
// The strip
// ----------------------------------------------------------------------------

/**
 * One row per repo in the caller's `coord.tenant_repos`, fed by
 * `useCiStatusStream` (REST seed + WS push, polling fallback). Plan
 * `2026-05-25-ci-status-dashboard-plan.md` Phase 4 (panel) + Phase 5
 * (notify-when-green gate action), re-homed onto the Train tab by the
 * 2026-09-19 pipeline redesign — see this module's header.
 *
 * **It owns its own stream, and that is load-bearing.** The caller
 * (`MergeTrainActivity`) is mounted only while the Train tab is open, so
 * mounting the transport here is what makes "you pay for CI status when you
 * look at CI status" structurally true rather than a comment. Do not hoist the
 * hook to a parent that outlives the tab.
 *
 * It is NOT wrapped in a `<CollapsiblePanel>` any more: a panel whose parent
 * owns the fetch is the exact R7 violation this component used to be, and the
 * tab it now lives on is already the disclosure.
 */
export function CiRepoStrip() {
  const { byRepo, connected, seeded, error } = useCiStatusStream();

  const rows = useMemo(() => {
    return Array.from(byRepo.values()).sort((a, b) =>
      a.repo.localeCompare(b.repo)
    );
  }, [byRepo]);

  return (
    <section className="space-y-1.5" data-testid="ci-repo-strip">
      <div className="flex items-center gap-2">
        <h3 className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground m-0">
          Repo CI
        </h3>
        <Badge variant="outline" className="font-mono text-[10px]">
          {seeded ? rows.length : "—"}
        </Badge>
        <span
          className={`h-2 w-2 rounded-full ${
            connected ? "bg-green-500" : "bg-muted-foreground/40"
          }`}
          aria-label={connected ? "Live (WS connected)" : "Polling"}
          title={connected ? "Live (WS connected)" : "Polling"}
        />
        {/* Said once, here, because it is the thing an operator is most likely
            to mis-read off this strip: a red main is not this repo's PRs
            failing, and it is not a land freeze either. Coord reads every PR
            main-red, and a candidate whose own rebased CI is green can still
            land. */}
        <span
          className="text-[11px] text-muted-foreground truncate"
          title={RED_MAIN_HEADER}
        >
          {RED_MAIN_HEADER}
        </span>
      </div>
      {error && <p className="text-xs text-red-300 m-0">{error}</p>}
      {rows.length === 0 ? (
        // Absence is not zero. `byRepo` starts empty, so "no repos registered
        // for this tenant" was asserted for the whole duration of the REST
        // seed — a claim about the tenant's configuration made from a read
        // that had not come back. `seeded` is the discriminator, and until it
        // flips this says what is actually known, which is nothing.
        <p
          className="text-xs text-muted-foreground m-0"
          data-testid="ci-repo-strip-empty"
          data-seeded={String(seeded)}
        >
          {seeded ? "No repos registered for this tenant." : "Loading repo CI…"}
        </p>
      ) : (
        <div className="space-y-1">
          {rows.map((row) => (
            <CiStatusRow key={row.repo} row={row} />
          ))}
        </div>
      )}
    </section>
  );
}
