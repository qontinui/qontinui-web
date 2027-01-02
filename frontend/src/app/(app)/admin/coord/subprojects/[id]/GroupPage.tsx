"use client";

/**
 * A session group: how far its plans got, what waits there for the operator,
 * and the sessions, gates and pull requests it holds.
 * `/admin/coord/subprojects/<its id>`.
 *
 * The sentences come from `readGroup`; this file only places them. The group
 * and the states of its plans are two reads: one that fails says so in its own
 * place and leaves the other.
 */

import { useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { RefreshButton } from "@/components/console";
import { Button } from "@/components/ui/button";
import {
  ROWS_TICK_MS,
  useClock,
} from "@/app/(app)/admin/coord/_shared/agoClock";
import { Clamped } from "@/components/admin/coord/plan-progress/planPageParts";
import { ToneStrip } from "@/components/admin/coord/plan-progress/ToneStrip";
import { useWide } from "@/components/admin/coord/plan-progress/useWide";
import {
  agoWords,
  clockWords,
  msOf,
  onDayWords,
} from "@/components/admin/coord/plan-progress/words";
import { ContinueDialog } from "@/components/admin/coord/subprojects/ContinueDialog";
import {
  namesOfPlans,
  readGroup,
  type GroupReading,
} from "@/components/admin/coord/subprojects/groupPlans";
import {
  MergeDialog,
  MoveDialog,
  SubprojectTextDialog,
} from "@/components/admin/coord/subprojects/SubprojectDialogs";
import {
  defaultContinueRepos,
  readFailureWords,
} from "@/components/admin/coord/subprojects/subprojectStatus";
import type { SubprojectDetailResponse } from "@/lib/api/operations/coordSubprojects";
import {
  ChangeThisGroup,
  ContinueButton,
  type OpenDialog,
} from "./_components/GroupActions";
import {
  GroupGates,
  GroupHistory,
  GroupNotePart,
  GroupPullRequests,
  GroupSessions,
} from "./_components/GroupClosedParts";
import { GroupAsks, GroupPlans, PlanOutside } from "./_components/GroupPlans";
import { useGroupPlans } from "./_hooks/useGroupPlans";
import {
  useSubprojectDetail,
  type SubprojectDetailState,
} from "./_hooks/useSubprojectDetail";

/** From this much content on, the plans and the rest stand side by side. */
const WIDE_FROM = 1600;

const ALL_GROUPS = "/admin/coord/subprojects?tab=all";

const at = (iso: string | null) => {
  const ms = msOf(iso);
  return ms === null ? "an unknown time" : clockWords(ms);
};

const Small = ({ children, name }: { children: ReactNode; name: string }) => (
  <p
    className="text-xs text-muted-foreground [overflow-wrap:anywhere]"
    data-testid={`coord-subproject-${name}`}
  >
    {children}
  </p>
);

/** What its name alone does not say, small under it. */
function UnderTheName({
  detail,
  group,
  now,
}: {
  detail: SubprojectDetailResponse;
  group: GroupReading;
  now: number;
}) {
  const { status, closed_at } = detail.subproject;
  const closed = msOf(closed_at);
  const on = closed === null ? "" : ` ${onDayWords(closed, now)}`;
  return (
    <div className="mt-1 space-y-0.5">
      <Small name="size">
        {group.size}
        {group.alsoCalled !== null && ` Also called “${group.alsoCalled}”.`}
      </Small>
      {status === "done" && <Small name="declared">Marked as done{on}.</Small>}
      {status === "archived" && <Small name="declared">Archived{on}.</Small>}
      {detail.resolved_from && (
        <Small name="resolved-from">
          The group you opened was merged into this one.
        </Small>
      )}
    </div>
  );
}

function StateLine({
  line,
  read,
  plansAreLate,
  now,
}: {
  line: GroupReading["line"];
  read: Pick<SubprojectDetailState, "readAt" | "failure">;
  plansAreLate: boolean;
  now: number;
}) {
  const readAt = msOf(read.readAt);
  const says = [
    ...line.detail,
    plansAreLate &&
      "How far some of its plans got may be out of date: the last refresh failed.",
    read.failure === null &&
      readAt !== null &&
      `The group was read ${agoWords(readAt, now)}.`,
  ].filter(Boolean);
  return (
    <ToneStrip
      tone={line.tone}
      headline={line.headline}
      detail={
        <>
          {says.join(" ")}
          {read.failure !== null && (
            <span data-testid="coord-subproject-stale">
              {" "}
              This may be out of date: the last refresh failed (
              {readFailureWords(read.failure)}). The group was read at{" "}
              {at(read.readAt)}.
            </span>
          )}
        </>
      }
      data-testid="coord-subproject-state"
    />
  );
}

/** What stands in the place of a group that is not there. */
function NoGroup({
  state: { absence, failure, readAt },
}: {
  state: SubprojectDetailState;
}) {
  if (absence !== null)
    return (
      <div className="space-y-2 text-sm">
        <p data-testid="coord-subproject-not-found">
          There is no session group with this address in this project. It may
          have been archived, or the link is wrong.{" "}
          <Link href={ALL_GROUPS} className="underline underline-offset-2">
            All session groups
          </Link>
        </p>
        {failure !== null && (
          <p
            className="text-xs text-muted-foreground"
            role="status"
            data-testid="coord-subproject-not-found-stale"
          >
            Coord said so at {at(readAt)}. The last refresh failed (
            {readFailureWords(failure)}), so whether it exists now is not known.
          </p>
        )}
      </div>
    );
  return failure !== null ? (
    <ToneStrip
      tone="amber"
      headline={`This session group could not be read: ${readFailureWords(failure)}.`}
      detail="Whether it exists, and how it stands, is not known."
      data-testid="coord-subproject-unknown"
    />
  ) : (
    <ToneStrip
      tone="grey"
      headline="Reading this session group…"
      data-testid="coord-subproject-state"
    />
  );
}

/** Each is mounted only while it is open: it starts from the group as it was
 *  read then, and a reread never changes a field under somebody who types. */
function Dialogs({
  detail,
  dialog,
  onClose,
  onChanged,
}: {
  detail: SubprojectDetailResponse;
  dialog: OpenDialog;
  onClose: () => void;
  onChanged: () => void;
}) {
  const router = useRouter();
  const { subproject } = detail;
  switch (dialog.kind) {
    case "continue":
      return (
        <ContinueDialog
          open
          onClose={onClose}
          subprojectId={subproject.id}
          subprojectTitle={subproject.title}
          suggestedRepos={defaultContinueRepos(detail.prs ?? [])}
          nextSteps={detail.next_steps ?? null}
          onContinued={onChanged}
        />
      );
    case "text":
      return (
        <SubprojectTextDialog
          open
          onClose={onClose}
          field={dialog.field}
          subprojectId={subproject.id}
          initial={subproject[dialog.field] ?? ""}
          onSaved={onChanged}
        />
      );
    case "merge":
      return (
        <MergeDialog
          open
          onClose={onClose}
          subproject={subproject}
          onMerged={(intoId) =>
            router.push(
              `/admin/coord/subprojects/${encodeURIComponent(intoId)}`
            )
          }
        />
      );
    case "move":
      return (
        <MoveDialog
          open
          onClose={onClose}
          subproject={subproject}
          preset={dialog.preset}
          onMoved={onChanged}
        />
      );
  }
}

export function GroupPage({ id }: { id: string }) {
  const state = useSubprojectDetail(id);
  const { detail } = state;
  const states = useGroupPlans(detail === null ? null : namesOfPlans(detail));
  const now = useClock(ROWS_TICK_MS);
  const { wide, ref } = useWide(WIDE_FROM);
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const group = useMemo(
    () => (detail === null ? null : readGroup(detail, states.plans, now)),
    [detail, states.plans, now]
  );

  const refresh = () => Promise.all([state.refresh(), states.refresh()]);
  const onMove = (preset: Extract<OpenDialog, { kind: "move" }>["preset"]) =>
    setDialog({ kind: "move", preset });
  const withoutPlan = group?.plans.length === 0;
  // With nothing open that a plan could tell, going on is the page's own act.
  const continueAtTheTop =
    group?.plans.every((p) => p.kind === "shipped" || p.kind === "closed") ??
    false;

  const whatHappenedAndWhatToChange = (one: SubprojectDetailResponse) => (
    <>
      <GroupHistory detail={one} wide={wide} now={now} />
      <ChangeThisGroup
        detail={one}
        wide={wide}
        continueAtTheTop={continueAtTheTop}
        onOpen={setDialog}
        onChanged={refresh}
      />
    </>
  );
  // A few plans leave room under them when two columns stand side by side.
  const underThePlans = wide && !withoutPlan;

  return (
    <div
      ref={ref}
      className="@container/plan-page space-y-4 p-3 sm:p-6"
      data-testid="coord-subproject-detail-page"
      data-ui-bridge-id="coord-subproject-detail"
    >
      <div
        className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-2 @min-[45rem]/plan-page:grid-cols-[auto_minmax(0,1fr)_auto_auto]"
        data-testid="coord-subproject-header"
      >
        <Button
          asChild
          variant="ghost"
          size="sm"
          className="justify-self-start text-muted-foreground"
        >
          <Link
            href="/admin/coord/subprojects"
            data-testid="coord-subproject-back"
          >
            <ArrowLeft className="size-3.5" aria-hidden />
            Subprojects
          </Link>
        </Button>
        <div className="order-2 col-span-2 @min-[45rem]/plan-page:order-none @min-[45rem]/plan-page:col-span-1 @min-[45rem]/plan-page:pt-1.5">
          <Clamped
            as="h2"
            text={group?.title ?? "Session group"}
            clamp="@max-[36rem]/plan-page:line-clamp-3"
            className="text-sm font-semibold [overflow-wrap:anywhere]"
            data-testid="coord-subproject-title"
          />
          {detail !== null && group !== null && (
            <UnderTheName detail={detail} group={group} now={now} />
          )}
        </div>
        <div className="order-4 col-span-2 empty:hidden @min-[45rem]/plan-page:order-none @min-[45rem]/plan-page:col-span-1">
          {group !== null && continueAtTheTop && (
            <ContinueButton
              main={group.line.tone === "red" && group.asks.length === 0}
              onOpen={setDialog}
            />
          )}
        </div>
        <RefreshButton
          className="order-1 @min-[45rem]/plan-page:order-none"
          onRefresh={refresh}
          label="Read this session group again"
          title="The page also reads itself again every minute."
          data-testid="coord-subproject-refresh"
        />
        <div className="order-3 col-span-full @min-[45rem]/plan-page:order-none">
          {group === null ? (
            <NoGroup state={state} />
          ) : (
            <StateLine
              line={group.line}
              read={state}
              plansAreLate={states.late}
              now={now}
            />
          )}
        </div>
      </div>

      {detail !== null && group !== null && (
        <>
          <GroupAsks asks={group.asks} now={now} />
          {detail.subproject.goal && (
            <div className="max-w-5xl">
              <Clamped
                text={`Goal: ${detail.subproject.goal}`}
                clamp="line-clamp-2 @max-[20rem]/plan-page:line-clamp-3"
                className="whitespace-pre-wrap text-sm text-muted-foreground [overflow-wrap:anywhere]"
                data-testid="coord-subproject-goal"
              />
            </div>
          )}
          {group.outside !== null && <PlanOutside plan={group.outside} />}

          <div
            className="grid gap-x-8 gap-y-6 @min-[1600px]/plan-page:grid-cols-[min(60%,1100px)_minmax(0,1fr)]"
            data-testid="coord-subproject-plans-prs"
          >
            <div className="min-w-0 space-y-4">
              {withoutPlan ? (
                <>
                  <GroupNotePart detail={detail} wide={wide} open now={now} />
                  <GroupGates detail={detail} wide={wide} open />
                </>
              ) : (
                <GroupPlans plans={group.plans} onMove={onMove} />
              )}
              {underThePlans && whatHappenedAndWhatToChange(detail)}
            </div>
            <div className="min-w-0 space-y-4">
              <GroupSessions
                detail={detail}
                wide={wide}
                now={now}
                onMove={onMove}
              />
              <GroupPullRequests detail={detail} wide={wide} />
              {!withoutPlan && (
                <>
                  <GroupGates detail={detail} wide={wide} />
                  <GroupNotePart detail={detail} wide={wide} now={now} />
                </>
              )}
              {!underThePlans && whatHappenedAndWhatToChange(detail)}
            </div>
          </div>

          <p
            className="break-all font-mono text-[11px] text-muted-foreground"
            data-testid="coord-subproject-raw"
          >
            {detail.subproject.id}
          </p>

          {dialog !== null && (
            <Dialogs
              detail={detail}
              dialog={dialog}
              onClose={() => setDialog(null)}
              onChanged={refresh}
            />
          )}
        </>
      )}
    </div>
  );
}
