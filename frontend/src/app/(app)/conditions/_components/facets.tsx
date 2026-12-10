"use client";

/**
 * How the Regression Tests page names what the store now keeps about a group
 * and a run (plan
 * `2026-11-26-acceptance-results-are-not-kept-and-the-regression-tests-page-has-no-role-beside-ci`
 * Phase 14): its kind, who decided its verdicts (the oracle) and the build it
 * checked. One home for the words, so the group list, the run history and a
 * check's history cannot drift apart.
 */

import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import type {
  ConditionGroup,
  ConditionIngestSource,
  ConditionIngestState,
} from "../types";

/** Each kind this page knows, in the words the page uses for it. */
const KIND_LABELS: ReadonlyMap<string, string> = new Map([
  ["judged", "Judged"],
  ["deployed-watch", "Deployed watch"],
  ["ingested-spec", "CI acceptance"],
]);

/** What each kind is, for the badge's title. */
const KIND_TITLES: ReadonlyMap<string, string> = new Map([
  [
    "judged",
    "An AI agent judges these checks against the target. Its verdicts are " +
      "uncalibrated and gate nothing.",
  ],
  [
    "deployed-watch",
    "A program checks the deployed target; its results are read here, not " +
      "run from this page.",
  ],
  [
    "ingested-spec",
    "The product repo's acceptance criteria. CI runs them; this page keeps " +
      "what ran, when and against which build.",
  ],
]);

/** A kind's label; a word this build does not know renders as itself. */
export function kindLabel(kind: string | null | undefined): string {
  if (!kind) return "unknown";
  return KIND_LABELS.get(kind) ?? kind;
}

export function KindBadge({ kind }: { kind: string | null | undefined }) {
  return (
    <Badge
      variant="outline"
      className="shrink-0 text-muted-foreground"
      title={kind ? KIND_TITLES.get(kind) : "Coord did not say what kind"}
      data-testid="group-kind"
    >
      {kind ? kindLabel(kind) : "Kind unknown"}
    </Badge>
  );
}

/** The oracle in words. */
export function oracleLabel(oracle: string | null | undefined): string {
  if (oracle === "model") return "Model-judged";
  if (oracle === "deterministic") return "Deterministic";
  if (!oracle || oracle === "unknown") return "Oracle unknown";
  return oracle;
}

/**
 * Whether a verdict came from a model, and so is attention rather than a pass
 * or a fail. Coord serves `oracle` and `calibrated` on every group and run;
 * where they are absent, `dispatched` decides: a dispatched run is model-judged
 * by construction (coord's `oracle_for` answers `model` for any group without a
 * source), and a group served without facets predates the kinds, when every
 * group was dispatched.
 */
export function isUncalibrated(
  oracle: string | null | undefined,
  calibrated: boolean | null | undefined,
  dispatched: boolean
): boolean {
  if (calibrated === false || oracle === "model") return true;
  // Only a program's verdict is authoritative. An `unknown` oracle (a grammar
  // this coord does not know) or a word this build does not know is not one.
  if (oracle === "deterministic") return false;
  if (oracle) return true;
  return dispatched;
}

/** A group's verdicts are not a program's (a model's, or an unknown judge's). */
export function groupIsUncalibrated(group: ConditionGroup): boolean {
  return isUncalibrated(
    group.oracle,
    group.calibrated,
    group.ingested !== true && !group.ingest_source
  );
}

/** A group's results are read from a source, so nothing here may change it. */
export function groupIsIngested(group: ConditionGroup): boolean {
  return group.ingested === true || Boolean(group.ingest_source);
}

/** A run trigger that means the run was dispatched to an agent. */
export function triggerIsDispatched(
  trigger: string | null | undefined
): boolean {
  return trigger === "manual" || trigger === "scheduled";
}

/**
 * The badge a model's verdict gets in place of a pass or a fail: neutral
 * "Attention — uncalibrated", with the model's own word in small text. An
 * unknown or any other status is not a verdict and is left to `StatusBadge`.
 */
export function UncalibratedBadge({
  said,
  oracle,
}: {
  said: string;
  /** The served oracle; absent or `model` reads as a model's verdict. */
  oracle?: string | null;
}) {
  const byModel = !oracle || oracle === "model";
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5">
      <Badge
        variant="outline"
        className="text-muted-foreground"
        title={
          byModel
            ? "A model judged this. Its verdicts are not calibrated, so they ask for attention and gate nothing."
            : "Who decided this verdict is unknown, so it asks for attention and is not shown as a pass or a fail."
        }
        data-testid="uncalibrated-badge"
      >
        {byModel ? "Attention — uncalibrated" : "Attention — judge unknown"}
      </Badge>
      <span className="text-[11px] text-muted-foreground">
        {byModel ? "model" : "source"} said {said}
      </span>
    </span>
  );
}

/** A status that is a verdict a model could have given. */
export function isVerdictStatus(status: string | null | undefined): boolean {
  return status === "pass" || status === "fail";
}

/** The first 7 characters of a sha. */
export function shortSha(sha: string): string {
  return sha.slice(0, 7);
}

/**
 * The build a run checked: short sha, how coord knows it, and the branch.
 * A run that recorded no build says so rather than showing nothing.
 */
export function BuildLabel({
  sha,
  basis,
  branch,
  unavailable,
  className,
}: {
  sha: string | null | undefined;
  basis: string | null | undefined;
  branch: string | null | undefined;
  /**
   * Coord could not read the run's facets (`facets_unavailable`): the build
   * is unknown, which is not the same as "not recorded".
   */
  unavailable?: string | null;
  className?: string;
}) {
  if (!sha && unavailable) {
    return (
      <span
        className={cn("text-xs text-muted-foreground", className)}
        data-testid="run-build"
      >
        Build unknown (not readable: {unavailable})
      </span>
    );
  }
  return (
    <span
      className={cn("text-xs text-muted-foreground", className)}
      data-testid="run-build"
    >
      {sha ? (
        <>
          Build{" "}
          <span className="font-mono text-foreground">{shortSha(sha)}</span>
          {basis ? ` (${basis.replaceAll("_", " ")})` : " (basis unknown)"}
        </>
      ) : (
        "Build not recorded"
      )}
      {branch ? ` on ${branch}` : ""}
    </span>
  );
}

/** Where an ingested group reads from, in one line. */
export function sourceLine(
  source: ConditionIngestSource | null | undefined
): string {
  if (!source) return "Source not served";
  if (source.producer === "coord_finding_block") {
    return [source.topic && `finding topic ${source.topic}`, source.grammar]
      .filter(Boolean)
      .join(" · ");
  }
  const where = [source.repo, source.workflow, source.job]
    .filter(Boolean)
    .join(" › ");
  return (
    [where, source.grammar].filter(Boolean).join(" · ") || "Source not served"
  );
}

/**
 * Whether coord could read the source. An unread or never-made listing is
 * unknown, never "nothing new".
 */
export function ingestStateLine(
  state: ConditionIngestState | null | undefined
): {
  text: string;
  unknown: boolean;
} {
  if (!state) {
    return { text: "Whether the source was read is unknown", unknown: true };
  }
  if (state.state === "read") {
    return {
      text: state.listed_at
        ? `Source last read ${fmtWhen(state.listed_at)}`
        : "Source read",
      unknown: false,
    };
  }
  if (state.reason === "never_listed") {
    return {
      text: "Unknown — the source has not been read yet",
      unknown: true,
    };
  }
  const since = state.unread_since
    ? ` since ${fmtWhen(state.unread_since)}`
    : "";
  const why = state.last_error ? `: ${state.last_error}` : "";
  return {
    text: `Unknown — the source could not be read${since}${why}`,
    unknown: true,
  };
}

export function fmtWhen(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}
