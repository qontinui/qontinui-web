"use client";

import { CoordAdminOnly } from "@/components/admin/coord/CoordAdminOnly";
import { cn } from "@/lib/utils";
import { useActivityPage } from "../_hooks/useActivityPage";
import type { LineGroup } from "../_lib/activityLines";
import { mayNeedYouSentence } from "../_lib/listWords";
import { missingNote, windowNote } from "../_lib/notes";
import { atLeast } from "../_lib/stateLine";
import { ChecksLine } from "./ChecksLine";
import { ClosedGroup } from "./ClosedGroup";
import { FollowUps } from "./FollowUps";
import { GroupSection } from "./GroupSection";
import { NothingShown } from "./NothingShown";
import { NotRead } from "./NotRead";
import { SidePanel } from "./SidePanel";
import { StateStrip } from "./StateStrip";
import { ToolLine } from "./ToolLine";
import { WhatRuns } from "./WhatRuns";

/** What the overlord did with each session, and how to say that it was wrong. */
export function Activity() {
  const page = useActivityPage();
  const { activity, comments, filter, groups, now, open, phone, tools, wide } =
    page;

  const section = (group: LineGroup) =>
    activity &&
    (group.list === "may_need_you" ? (
      <ClosedGroup
        key={group.list}
        list={group.list}
        label={mayNeedYouSentence(group, activity, filter)}
        lines={group.lines}
        page={page}
      />
    ) : (
      <GroupSection
        key={group.list}
        group={group}
        atLeast={atLeast(activity)}
        page={page}
      />
    ));
  const isForYou = ({ list }: LineGroup) =>
    list === "needs_you" || list === "may_need_you";
  const needsYou = groups.filter(isForYou).map(section);
  const notes = activity && [
    windowNote(activity, tools.hours, page.error !== null, filter.since, now),
    page.missing && missingNote(activity),
  ];

  return (
    <>
      <StateStrip page={page} />
      <ChecksLine page={page} />
      <div
        className={cn(
          "grid items-start gap-4",
          wide && open
            ? "grid-cols-[minmax(0,5fr)_minmax(0,3fr)]"
            : "grid-cols-1"
        )}
      >
        <div
          className="@container/lines min-w-0 space-y-3"
          aria-busy={activity !== null && activity.hours !== tools.hours}
        >
          {phone && needsYou}
          <ToolLine page={page} />
          <div role="status" className="space-y-1 text-sm empty:hidden">
            {notes?.map((note) => note && <p key={note}>{note}</p>)}
          </div>
          {comments.state === "failed" && (
            <NotRead
              id="overlord-activity-comments-again"
              what="Your comments could not be read, so a line below may not say that you have answered it."
              why={comments.error}
              onAgain={comments.refresh}
            />
          )}
          {!phone && needsYou}
          {groups
            .filter((group) => !isForYou(group) && group.list !== "follow_ups")
            .map(section)}
          {activity && (
            <>
              <NothingShown activity={activity} page={page} />
              <FollowUps activity={activity} page={page} />
            </>
          )}
          <WhatRuns activity={activity} now={now} />
          <p className="text-xs text-muted-foreground">
            The overlord does not look at a session that is set to “Hands off”,
            so it does not appear here.
            {/* A member reads it at the top of the page. */}
            <CoordAdminOnly>
              {" "}
              “You” on this page means the administrators of this project.
            </CoordAdminOnly>
          </p>
        </div>
        {wide && open && <SidePanel line={open} page={page} />}
      </div>
    </>
  );
}
