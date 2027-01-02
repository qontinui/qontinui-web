"use client";

/**
 * /admin/coord/plan-candidates — which plan a session should start next, why,
 * and the start itself. `readyPlans.ts` holds the order and its reasons; the
 * opened row is the one `/admin/coord/plans` uses.
 */

import {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Search, SlidersHorizontal } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  HealthStrip,
  RecordList,
  RecordRow,
  RefreshButton,
  relativeTime,
} from "@/components/console";
import { PlanDifficultyBadge } from "@/components/admin/coord/PlanDifficultyBadge";
import {
  DIFFICULTY_FILTERS,
  difficultyCell,
  type DifficultyFilter,
  type DifficultyIndex,
} from "@/components/admin/coord/planDifficulty";
import {
  describePlanStatus,
  planIdentity,
} from "@/components/admin/coord/planStatus";
import { SpawnModal } from "@/components/admin/coord/SpawnModal";
import { PlanListDetail, type SpawnTarget } from "../plans/PlanListDetail";
import { sessionLabel } from "../plans/planList";
import { useArtifactDocument } from "../plans/useArtifactDocument";
import { usePlanDifficulty } from "../work-units/usePlanDifficulty";
import {
  caution,
  describePrerequisites,
  filterPlans,
  inWords,
  readPrerequisites,
  readyInstructions,
  repoOptions,
  whyFirst,
  type PrerequisiteIndex,
  type ReadyFilter,
  type ReadyPlan,
} from "./readyPlans";
import {
  usePrerequisites,
  useReadyPlans,
  type ReadyState,
} from "./useReadyPlans";

/** What the form opens with: the plan, and the row's own facts about it. */
type StartTarget = SpawnTarget & { plan: ReadyPlan };

const FIRST_SHOWN = 5;
const REST_SHOWN = 10;
/** How many more each press of "Show more" adds. */
const MORE = 25;
const ANY_REPO = "any";
const NO_PLANS: readonly ReadyPlan[] = [];
const NO_SLUGS: readonly string[] = [];

/** What the row says about the plan: a caution before a reason. */
function rowNote(
  plan: ReadyPlan,
  prerequisites: PrerequisiteIndex,
  started: boolean
): { text: string; strong: boolean } | null {
  const session = sessionLabel(plan.item.work);
  if (session !== null) return { text: session, strong: true };
  if (started) return { text: "Session requested", strong: true };
  const careful = caution(plan);
  if (plan.dependsOn.length > 0) {
    const reading = readPrerequisites(plan, prerequisites);
    if (reading.kind === "free" && careful !== null) {
      return { text: careful, strong: true };
    }
    return {
      text: describePrerequisites(reading),
      strong: reading.kind === "free",
    };
  }
  if (careful !== null) return { text: careful, strong: true };
  const why = whyFirst(plan);
  if (why !== null) return { text: why, strong: true };
  return plan.area === null
    ? null
    : { text: inWords(plan.area), strong: false };
}

function Prerequisites({
  plan,
  index,
}: {
  plan: ReadyPlan;
  index: PrerequisiteIndex;
}) {
  return (
    <div data-testid="coord-candidate-prerequisites">
      <p>The plan says these come first:</p>
      <ul className="list-disc pl-5">
        {plan.dependsOn.map((slug) => {
          const found = index.get(slug);
          return (
            <li key={slug} className="[overflow-wrap:anywhere]">
              <Link
                href={`/admin/coord/work-units/${encodeURIComponent(slug)}`}
                className="underline underline-offset-2"
              >
                {slug}
              </Link>
              {": "}
              {found === undefined
                ? "checking…"
                : found === null
                  ? "its status could not be read"
                  : describePlanStatus(found.status).label.toLowerCase()}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Why the plan is listed here, above the panel the Plans page shows. */
function WhyListed({
  plan,
  prerequisites,
}: {
  plan: ReadyPlan;
  prerequisites: PrerequisiteIndex;
}) {
  const facts = [
    whyFirst(plan),
    plan.steps > 0 ? `${plan.steps} step${plan.steps === 1 ? "" : "s"}` : null,
    plan.repos.length > 0 ? `Changes ${plan.repos.join(", ")}` : null,
  ].filter((fact) => fact !== null);
  return (
    <div
      className="space-y-1 border-x border-border bg-card px-4 pt-3 text-sm"
      data-testid="coord-candidate-why"
    >
      {facts.length > 0 && <p>{facts.join(" · ")}</p>}
      {plan.codeMoved && (
        <p>
          The code this plan was checked against has changed. Have a session
          check the plan again before it builds.
        </p>
      )}
      {plan.startedBefore && plan.item.work.kind !== "working" && (
        <p>
          A session started this plan before and stopped. Part of it may already
          be built.
        </p>
      )}
      {plan.dependsOn.length > 0 && (
        <Prerequisites plan={plan} index={prerequisites} />
      )}
    </div>
  );
}

function PlanRow({
  plan,
  difficulty,
  prerequisites,
  started,
  expanded,
  onToggle,
  actions,
  onStart,
}: {
  plan: ReadyPlan;
  difficulty: DifficultyIndex;
  prerequisites: PrerequisiteIndex;
  /** A session for it was requested from this page. */
  started: boolean;
  expanded: boolean;
  onToggle: () => void;
  actions: ReturnType<typeof useArtifactDocument>;
  onStart: (target: StartTarget) => void;
}) {
  const { item } = plan;
  const date = planIdentity(item.slug, item.authoredAt);
  const note = rowNote(plan, prerequisites, started);
  const cell = difficultyCell(difficulty, item.slug);
  const [repo, ...otherRepos] = plan.repos;
  return (
    <RecordRow
      data-testid="coord-candidate-row"
      // On a narrow row the date moves under the title, which needs the width.
      className="@max-[45rem]/record-row:[&>[data-console-row]>[data-slot=badge]:first-child]:hidden"
      identity={date}
      label={
        <>
          <span
            className="@max-[45rem]/record-row:line-clamp-2 @max-[45rem]/record-row:whitespace-normal"
            title={item.title}
          >
            {item.title}
          </span>
          <span className="block truncate text-xs text-muted-foreground @min-[45rem]/record-row:hidden">
            {note ? `${note.text} · ${date}` : date}
          </span>
        </>
      }
      status={
        <>
          {note && (
            <Badge
              variant="outline"
              className={`hidden max-w-[18rem] text-[11px] @min-[45rem]/record-row:inline-flex ${note.strong ? "text-foreground" : "text-muted-foreground"}`}
              title={note.text}
              data-testid="coord-candidate-note"
            >
              <span className="truncate">{note.text}</span>
            </Badge>
          )}
          {repo !== undefined && (
            <span
              className="hidden max-w-[11rem] shrink-0 truncate text-xs text-muted-foreground @min-[53rem]/record-row:inline"
              title={plan.repos.join(", ")}
            >
              {repo}
              {otherRepos.length > 0 && ` +${otherRepos.length}`}
            </span>
          )}
          {cell.kind === "rated" && (
            <span className="hidden shrink-0 @min-[45rem]/record-row:inline-flex">
              <PlanDifficultyBadge cell={cell} />
            </span>
          )}
        </>
      }
      expanded={expanded}
      onToggle={onToggle}
    >
      <WhyListed plan={plan} prerequisites={prerequisites} />
      <PlanListDetail
        item={item}
        difficulty={cell}
        actions={actions}
        onStart={(target) => onStart({ ...target, plan })}
      />
    </RecordRow>
  );
}

function headlineOf(ready: ReadyState): {
  level: "green" | "amber";
  headline: string;
  detail?: string;
} {
  if (ready.state === "pending") {
    return { level: "amber", headline: "Reading which plans are ready…" };
  }
  if (ready.state === "failed") {
    return {
      level: "amber",
      headline: "Unknown which plans are ready",
      detail: "The list could not be read. Press refresh.",
    };
  }
  const { first, rest, waiting, taken } = ready.plans;
  const startable = [...first, ...rest];
  const unread = startable.filter((p) => p.item.work.kind === "unknown").length;
  const floor = ready.complete ? "" : "at least ";
  const parts: string[] = [];
  if (waiting.length > 0) {
    parts.push(`${floor}${waiting.length} more name another plan first`);
  }
  if (taken.length > 0) {
    parts.push(`${floor}${taken.length} already with a session`);
  }
  if (unread > 0) parts.push(`sessions not read for ${unread}`);
  parts.push(`read ${relativeTime(new Date(ready.readAt).toISOString())}`);
  if (ready.refreshFailed) parts.push("the last refresh failed");
  const n = startable.length;
  return {
    level: ready.refreshFailed || unread > 0 ? "amber" : "green",
    headline:
      n === 0 && ready.complete
        ? "No checked plan is ready to start"
        : `${ready.complete ? "" : "At least "}${n} checked plan${n === 1 ? " is" : "s are"} ready to start`,
    detail: parts.join(" · "),
  };
}

/** The address holds the filters, so a reload and a link keep them. */
function writeUrl(filter: ReadyFilter) {
  const url = new URL(window.location.href);
  const put = (key: string, value: string | null) =>
    value ? url.searchParams.set(key, value) : url.searchParams.delete(key);
  put("q", filter.q);
  put("repo", filter.repo);
  put("difficulty", filter.difficulty === "any" ? null : filter.difficulty);
  // `null`, not the current state: Next then reads the new address itself.
  window.history.replaceState(null, "", url);
}

function parseDifficulty(raw: string | null): DifficultyFilter {
  return DIFFICULTY_FILTERS.find((f) => f.value === raw)?.value ?? "any";
}

function PlanCandidates() {
  const params = useSearchParams();
  const repo = params.get("repo");
  const difficultyFilter = parseDifficulty(params.get("difficulty"));
  /** Typed text filters at once; the address follows it a moment later. */
  const addressQ = params.get("q") ?? "";
  const [q, setQ] = useState(addressQ);
  /** Texts this page wrote that the address has not shown yet. */
  const written = useRef<string[]>([]);
  useEffect(() => {
    const at = written.current.lastIndexOf(addressQ);
    if (at >= 0) written.current.splice(0, at + 1);
    // Not ours: a link or the browser's Back changed the address.
    else {
      written.current = [];
      setQ((was) => (was.trim() === addressQ ? was : addressQ));
    }
  }, [addressQ]);
  const filter: ReadyFilter = useMemo(
    () => ({ q: q.trim(), repo, difficulty: difficultyFilter }),
    [q, repo, difficultyFilter]
  );
  const filtered =
    filter.q !== "" || repo !== null || difficultyFilter !== "any";
  const [filtersOpen, setFiltersOpen] = useState(false);

  const [firstShown, setFirstShown] = useState(FIRST_SHOWN);
  const [restShown, setRestShown] = useState(REST_SHOWN);
  const [waitingOpen, setWaitingOpen] = useState(false);
  const [takenOpen, setTakenOpen] = useState(false);
  /** Held here, not in the row: a refresh may move the row meanwhile. */
  const [spawning, setSpawning] = useState<StartTarget | null>(null);

  /** coord lists a new session only after a while; the row says it at once. */
  const [started, setStarted] = useState<ReadonlySet<string>>(new Set());

  const { ready, refresh: refreshReady } = useReadyPlans();
  const { index: difficulty, refresh: refreshDifficulty } = usePlanDifficulty();
  const plans = ready.state === "loaded" ? ready.plans : null;
  // Asked of coord one by one, so only once the operator opens that group.
  const prerequisites = usePrerequisites(
    useMemo(
      () =>
        waitingOpen && plans
          ? plans.waiting.flatMap((p) => p.dependsOn)
          : NO_SLUGS,
      [waitingOpen, plans]
    )
  );
  const actions = useArtifactDocument(refreshReady);
  const resetPrerequisites = prerequisites.reset;
  const refresh = useCallback(() => {
    resetPrerequisites();
    return Promise.all([refreshReady(), refreshDifficulty()]);
  }, [refreshReady, refreshDifficulty, resetPrerequisites]);

  const all = useMemo(
    () =>
      plans
        ? [...plans.first, ...plans.rest, ...plans.waiting, ...plans.taken]
        : NO_PLANS,
    [plans]
  );
  const repos = useMemo(() => repoOptions(all), [all]);
  const match = (list: readonly ReadyPlan[] | undefined) =>
    filterPlans(list ?? NO_PLANS, filter, difficulty);
  const first = match(plans?.first);
  const rest = match(plans?.rest);
  const waiting = match(plans?.waiting);
  const taken = match(plans?.taken);
  const goals = all.filter((p) => p.goal !== null).length;

  const change = (next: Partial<ReadyFilter>) => {
    setFirstShown(FIRST_SHOWN);
    setRestShown(REST_SHOWN);
    const to = { ...filter, ...next };
    if (to.q !== filter.q) written.current.push(to.q);
    writeUrl(to);
  };

  const list = (
    items: readonly ReadyPlan[],
    shown: number,
    more: (() => void) | null,
    testId: string
  ) => (
    <>
      <RecordList
        items={items.slice(0, shown)}
        itemKey={(plan) => plan.item.key}
        loaded
        empty={<span />}
        renderRow={(plan, ctx) => (
          <PlanRow
            plan={plan}
            difficulty={difficulty}
            prerequisites={prerequisites.index}
            started={started.has(plan.item.slug)}
            expanded={ctx.expanded}
            onToggle={ctx.onToggle}
            actions={actions}
            onStart={setSpawning}
          />
        )}
      />
      {more !== null && items.length > shown && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={more}
          data-testid={`${testId}-more`}
        >
          Show {Math.min(MORE, items.length - shown)} more of{" "}
          {items.length - shown}
        </Button>
      )}
    </>
  );

  /** A group that stays closed until asked for. */
  const folded = (
    title: string,
    items: readonly ReadyPlan[],
    open: boolean,
    toggle: () => void,
    openLabel: string,
    testId: string
  ) =>
    items.length > 0 && (
      <section className="space-y-2" data-testid={testId}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">{title}</h2>
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-expanded={open}
            onClick={toggle}
            data-testid={`${testId}-toggle`}
          >
            {open ? "Hide" : openLabel}
          </Button>
        </div>
        {open && list(items, items.length, null, testId)}
      </section>
    );

  const strip = headlineOf(ready);
  /** Unread ratings match no level: then "nothing matches" says nothing. */
  const ratingsKnown =
    difficultyFilter === "any" || difficulty.state === "loaded";

  return (
    <div
      className="space-y-4 p-3 sm:p-6"
      data-testid="coord-plan-candidates-page"
    >
      <HealthStrip
        level={strip.level}
        headline={strip.headline}
        detail={strip.detail}
        data-testid="coord-plan-candidates-health"
      />

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-0 flex-1 basis-40">
          <Search
            className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
            aria-hidden
          />
          <Input
            type="search"
            className="pl-8"
            placeholder="Search plans"
            aria-label="Search ready plans"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              change({ q: e.target.value.trim() });
            }}
            data-testid="coord-candidates-search"
          />
        </div>
        <Button
          type="button"
          variant="outline"
          size="icon"
          className="sm:hidden"
          aria-expanded={filtersOpen}
          aria-label="Filters"
          onClick={() => setFiltersOpen((open) => !open)}
          data-testid="coord-candidates-filters"
        >
          <SlidersHorizontal className="size-4" aria-hidden />
        </Button>
        <RefreshButton
          onRefresh={refresh}
          label="Refresh plans"
          title="Reads the plans and their sessions again. The list also refreshes every 2 minutes."
          data-testid="coord-candidates-refresh"
        />
        <div
          className={`${filtersOpen ? "grid" : "hidden"} w-full grid-cols-2 gap-2 sm:flex sm:w-auto`}
        >
          <Select
            value={repo ?? ANY_REPO}
            onValueChange={(v) => change({ repo: v === ANY_REPO ? null : v })}
          >
            <SelectTrigger
              className="w-full sm:w-[200px]"
              aria-label="Repository"
              data-testid="coord-candidates-repo"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ANY_REPO}>Any repository</SelectItem>
              {repo !== null && !repos.some((r) => r.repo === repo) && (
                <SelectItem value={repo}>{repo}</SelectItem>
              )}
              {repos.map((r) => (
                <SelectItem key={r.repo} value={r.repo}>
                  {r.repo} ({r.count})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select
            value={difficultyFilter}
            onValueChange={(v) => change({ difficulty: parseDifficulty(v) })}
            // With no ratings read, every level would match nothing.
            disabled={
              difficulty.state !== "loaded" && difficultyFilter === "any"
            }
          >
            <SelectTrigger
              className="w-full sm:w-[170px]"
              aria-label="Difficulty"
              data-testid="coord-candidates-difficulty"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {DIFFICULTY_FILTERS.map((f) => (
                <SelectItem key={f.value} value={f.value}>
                  {f.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {!ratingsKnown && (
        <p
          className="text-sm text-destructive"
          data-testid="coord-candidates-difficulty-unread"
        >
          {difficulty.state === "failed"
            ? "The difficulty ratings could not be read, so this filter finds nothing."
            : "Reading the difficulty ratings…"}
        </p>
      )}

      {ready.state === "pending" && (
        <RecordList
          items={[]}
          itemKey={() => ""}
          loaded={false}
          skeletonRows={8}
          empty={null}
          renderRow={() => null}
        />
      )}

      {first.length > 0 && (
        <section className="space-y-2" data-testid="coord-candidates-first">
          <h2 className="text-sm font-semibold">Start with these</h2>
          {list(
            first,
            firstShown,
            () => setFirstShown((n) => n + MORE),
            "coord-candidates-first"
          )}
          <p className="text-xs text-muted-foreground">
            Plans that name a goal come first ({goals} of {all.length} do), then
            plans that others wait for. Plans with something to check first
            stand last.
          </p>
        </section>
      )}

      {rest.length > 0 && (
        <section className="space-y-2" data-testid="coord-candidates-rest">
          <h2 className="text-sm font-semibold">
            Other ready plans, newest first
            {rest.some((p) => caution(p) !== null) &&
              ", those with something to check last"}
          </h2>
          {list(
            rest,
            restShown,
            () => setRestShown((n) => n + MORE),
            "coord-candidates-rest"
          )}
        </section>
      )}

      {plans !== null &&
        first.length + rest.length === 0 &&
        filtered &&
        ratingsKnown && (
          <p
            className="text-sm text-muted-foreground"
            data-testid="coord-candidates-empty"
          >
            {ready.state === "loaded" && ready.complete
              ? "No ready plan matches."
              : "No match among the plans that were read."}{" "}
            <Button
              type="button"
              variant="link"
              size="sm"
              className="h-auto p-0"
              onClick={() => {
                setQ("");
                change({ q: "", repo: null, difficulty: "any" });
              }}
            >
              Clear the filters
            </Button>
          </p>
        )}

      {folded(
        `${waiting.length} name another plan that comes first`,
        waiting,
        waitingOpen,
        () => setWaitingOpen((open) => !open),
        "Check if those are done",
        "coord-candidates-waiting"
      )}
      {folded(
        `${taken.length} already with a session`,
        taken,
        takenOpen,
        () => setTakenOpen((open) => !open),
        "Show",
        "coord-candidates-taken"
      )}

      <p className="text-xs text-muted-foreground">
        Not here:{" "}
        <Link className="underline" href="/admin/coord/plans?tab=draft">
          drafts nobody has checked
        </Link>
        ,{" "}
        <Link className="underline" href="/admin/coord/plans?tab=blocked">
          blocked plans
        </Link>
        ,{" "}
        <Link className="underline" href="/admin/coord/plans?tab=idle">
          plans in progress with no session
        </Link>
        , and{" "}
        <Link className="underline" href="/admin/coord/plan-followups">
          follow-ups that have no plan
        </Link>
        .
      </p>

      {spawning !== null && (
        <SpawnModal
          open
          onClose={() => {
            setSpawning(null);
            void refreshReady();
          }}
          onSuccess={() =>
            setStarted((was) => new Set(was).add(spawning.planSlug))
          }
          planSlug={spawning.planSlug}
          workUnit={spawning.workUnit}
          instructions={readyInstructions(spawning.plan)}
          namedRepos={spawning.plan.repos}
        />
      )}
    </div>
  );
}

export default function CoordPlanCandidatesPage() {
  return (
    <Suspense fallback={null}>
      <PlanCandidates />
    </Suspense>
  );
}
