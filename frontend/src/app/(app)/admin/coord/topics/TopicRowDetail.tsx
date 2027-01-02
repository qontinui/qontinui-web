"use client";

/**
 * What opening a topic row shows: what the topic is, which of its subprojects
 * hold it up, and, for the first of them, what it is waiting for with a link to
 * the place to act. The list itself only carries the first thing coord noted,
 * which is mostly that it could not read everything; the subproject's own
 * answer is computed when asked, so it is read here, for one subproject.
 */

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import {
  NAVIGATION_ONLY_PROPS,
  RecordDetail,
  StatusBadge,
  relativeTime,
} from "@/components/console";
import { COORD_DASHBOARD_POLL_OPTIONS } from "@/components/operations/coordPollError";
import {
  TOPIC_HEADLINE_PALETTE,
  deriveMemberHeadline,
  deriveTopicStatus,
} from "@/components/admin/coord/topics/topicStatus";
import {
  fetchTopic,
  type TopicMember,
  type TopicSummary,
} from "@/lib/api/operations/coordTopics";
import {
  fetchSubproject,
  type SubprojectVerdict,
} from "@/lib/api/operations/coordSubprojects";
import {
  isUnconfirmed,
  noneStuckText,
  reasonLink,
  reasonText,
  stuckMembers,
  topicReason,
  usefulReasons,
} from "./topicList";

const MEMBERS_SHOWN = 5;
const REASONS_SHOWN = 3;
/** A subproject that moved on since the last check is passed over for the
 *  next, but each answer is a long read, so not for ever. */
const MAX_ASKED = 3;
const MOVED_ON: readonly string[] = ["done", "working", "waiting"];
const LINK = "font-medium underline underline-offset-2";

type Reading<T> =
  | { state: "pending" }
  | { state: "failed" }
  | { state: "loaded"; value: T };

/** One read, made when the row is opened; opening it again reads again. */
function useReading<T>(read: () => Promise<T>, key: string): Reading<T> {
  const [reading, setReading] = useState<Reading<T>>({ state: "pending" });
  useEffect(() => {
    let live = true;
    setReading({ state: "pending" });
    read().then(
      (value) => live && setReading({ state: "loaded", value }),
      () => live && setReading({ state: "failed" })
    );
    return () => {
      live = false;
    };
    // `read` is a new function each render; `key` names what it asks for.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return reading;
}

/** What one subproject waits for, by its own answer of this moment. */
function WaitsFor({
  member,
  onMovedOn,
}: {
  member: TopicMember;
  onMovedOn: () => void;
}) {
  const id = member.subproject_id;
  const reading = useReading<SubprojectVerdict | null>(
    async () =>
      (await fetchSubproject(id, COORD_DASHBOARD_POLL_OPTIONS)).verdict ?? null,
    id
  );
  const movedOn =
    reading.state === "loaded" &&
    reading.value !== null &&
    MOVED_ON.includes(reading.value.headline);
  useEffect(() => {
    if (movedOn) onMovedOn();
  }, [movedOn, onMovedOn]);
  if (reading.state === "pending") {
    return (
      <p className="text-xs text-muted-foreground" role="status">
        Reading what it is waiting for. This can take half a minute.
      </p>
    );
  }
  if (reading.state === "failed" || reading.value === null) {
    return (
      <p
        className="text-xs text-amber-200"
        data-testid="coord-topic-waits-failed"
      >
        What it is waiting for could not be read. Its own page may say.
      </p>
    );
  }
  const verdict = reading.value;
  const now = deriveMemberHeadline(verdict);
  if (movedOn) {
    return (
      <p
        className="text-xs text-muted-foreground"
        data-testid="coord-topic-waits"
      >
        Just checked: it is now {now.label.toLowerCase()} and no longer holds
        this topic up.
      </p>
    );
  }
  const reasons = usefulReasons(verdict.reasons ?? []);
  const rest = reasons.length - REASONS_SHOWN;
  return (
    <div className="space-y-1" data-testid="coord-topic-waits">
      {verdict.headline !== member.headline && (
        <p className="text-xs text-muted-foreground">
          Just checked: it is now {now.label.toLowerCase()}.
        </p>
      )}
      {reasons.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {(verdict.reasons ?? []).length > 0
            ? "Could not find what it needs: coord did not read everything in it."
            : "coord gives no reason."}
        </p>
      ) : (
        <ul className="list-none space-y-1.5 p-0">
          {reasons.slice(0, REASONS_SHOWN).map((r, i) => {
            const link = reasonLink(r.refs ?? []);
            const text = reasonText(r);
            return (
              <li key={`${r.kind}:${i}`} className="text-[13px]">
                <span
                  className="line-clamp-3 [overflow-wrap:anywhere]"
                  title={text}
                >
                  {text}
                </span>
                {link &&
                  (link.external ? (
                    <a
                      href={link.href}
                      target="_blank"
                      rel="noreferrer"
                      className={LINK}
                    >
                      {link.text}
                    </a>
                  ) : (
                    <Link href={link.href} className={LINK}>
                      {link.text}
                    </Link>
                  ))}
              </li>
            );
          })}
        </ul>
      )}
      {rest > 0 && (
        <p className="text-xs text-muted-foreground">
          {rest} more on its page.
        </p>
      )}
    </div>
  );
}

const isUnknown = (m: TopicMember) =>
  deriveMemberHeadline(m).kind === "unknown";

function StuckSubprojects({
  t,
  members,
}: {
  t: TopicSummary;
  members: readonly TopicMember[];
}) {
  const { kind } = deriveTopicStatus(t);
  const [asked, setAsked] = useState(1);
  const onMovedOn = useCallback(() => setAsked((n) => n + 1), []);
  const stuck = stuckMembers(members, kind, t.top_reason);
  if (stuck.length === 0) {
    return (
      <p className="text-[13px]" data-testid="coord-topic-none-stuck">
        {noneStuckText(members, t.last_rollup_as_of !== null)}
      </p>
    );
  }
  const rest = stuck.length - MEMBERS_SHOWN;
  return (
    <div className="space-y-2" data-testid="coord-topic-stuck">
      <h3 className="text-xs font-semibold text-muted-foreground">
        {isUnknown(stuck[0]!)
          ? "Subprojects that could not be read"
          : "What holds it up"}
      </h3>
      <ul className="list-none space-y-2 p-0">
        {stuck.slice(0, MEMBERS_SHOWN).map((m, i) => (
          <li key={m.subproject_id} className="space-y-1">
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <StatusBadge
                status={deriveMemberHeadline(m)}
                palette={TOPIC_HEADLINE_PALETTE}
              />
              <Link
                href={`/admin/coord/subprojects/${encodeURIComponent(m.subproject_id)}`}
                className={`${LINK} min-w-0 [overflow-wrap:anywhere]`}
                data-testid="coord-topic-stuck-link"
              >
                {m.subproject_title || "Subproject without a name"}
              </Link>
            </span>
            {!isUnknown(m) && i < Math.min(asked, MAX_ASKED) && (
              <WaitsFor member={m} onMovedOn={onMovedOn} />
            )}
          </li>
        ))}
      </ul>
      {rest > 0 && (
        <p className="text-xs text-muted-foreground">
          {rest} more on the topic&apos;s page.
        </p>
      )}
    </div>
  );
}

export function TopicRowDetail({
  t,
  others,
}: {
  t: TopicSummary;
  /** How many other topics the same subproject holds up. */
  others: number;
}) {
  const { kind } = deriveTopicStatus(t);
  const stuckKind =
    kind === "needs_you" || kind === "stalled" || kind === "unknown";
  const reading = useReading(
    () =>
      stuckKind
        ? fetchTopic(t.id, COORD_DASHBOARD_POLL_OPTIONS)
        : Promise.resolve(null),
    `${t.id}:${stuckKind}`
  );
  const members =
    reading.state === "loaded" ? (reading.value?.members ?? null) : null;
  const reason = topicReason(t);
  const unread = t.unknown_members ?? 0;
  const facts = [
    isUnconfirmed(t) ? "Nobody has confirmed this topic yet." : "",
    others > 0
      ? `The same subproject also holds up ${others} other topic${others === 1 ? "" : "s"}.`
      : "",
    unread > 0 ? `${unread} of its subprojects could not be read.` : "",
    (t.subprojects_working ?? 0) > 0
      ? `${t.subprojects_working} being worked on now.`
      : "",
    t.last_rollup_as_of
      ? `Checked ${relativeTime(t.last_rollup_as_of)}.`
      : "Never checked yet.",
  ].filter(Boolean);
  return (
    <RecordDetail
      why={t.summary ? <p>{t.summary}</p> : null}
      problems={
        <>
          {stuckKind && reading.state === "pending" && (
            <p className="text-xs text-muted-foreground" role="status">
              Reading its subprojects…
            </p>
          )}
          {stuckKind && reading.state !== "pending" && members === null && (
            <p
              className="text-xs text-amber-200"
              data-testid="coord-topic-members-failed"
            >
              Its subprojects could not be read. Close and open the row to try
              again.
            </p>
          )}
          {members !== null && <StuckSubprojects t={t} members={members} />}
          {reason !== null && members === null && (
            <p className="line-clamp-4 text-[13px] [overflow-wrap:anywhere]">
              {reason.text}
            </p>
          )}
          <p
            className="text-xs text-muted-foreground"
            data-testid="coord-topic-facts"
          >
            {facts.join(" ")}
          </p>
        </>
      }
      actions={
        <Button asChild size="sm" variant="outline">
          <Link
            {...NAVIGATION_ONLY_PROPS}
            href={`/admin/coord/topics/${encodeURIComponent(t.id)}`}
            data-testid="coord-topic-open"
          >
            Open topic
          </Link>
        </Button>
      }
    />
  );
}
