"use client";

/**
 * What opening a topic row shows: first what its subprojects wait for, with the
 * place to act, then what the topic is about. The list itself only carries the first thing coord noted,
 * which is mostly that it could not read everything; the subproject's own
 * answer is computed when asked, so it is read here, for one subproject.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import {
  NAVIGATION_ONLY_PROPS,
  RecordDetail,
  StatusBadge,
  relativeTime,
} from "@/components/console";
import { QuestionRecommendation } from "@/components/admin/coord/QuestionRecommendation";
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
  fetchSubprojects,
  type SubprojectReason,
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
import type { KeptRead } from "./_hooks/useKeptReads";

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

/** One read, made when the row is opened and again in each `round` (the
 *  operator pressed Refresh). */
function useReading<T>(
  read: () => Promise<T>,
  key: string,
  round: number,
  /** Leave the last answer on screen while the next round is read. */
  hold = false
): Reading<T> {
  const asked = useRef(key);
  const [reading, setReading] = useState<Reading<T>>({ state: "pending" });
  useEffect(() => {
    let live = true;
    if (!hold || asked.current !== key) setReading({ state: "pending" });
    asked.current = key;
    read().then(
      (value) => live && setReading({ state: "loaded", value }),
      () => live && setReading({ state: "failed" })
    );
    return () => {
      live = false;
    };
    // `read` is a new function each render; `key` names what it asks for.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, round]);
  return reading;
}

/** One reason: a question with its answer button, anything else with a link. */
function Reason({ r }: { r: SubprojectReason }) {
  const link = reasonLink(r.refs ?? []);
  const text = reasonText(r);
  if (link?.question) {
    return (
      <div className="space-y-1.5">
        <p
          className="line-clamp-6 text-sm [overflow-wrap:anywhere]"
          title={text}
        >
          {text}
        </p>
        <QuestionRecommendation questionId={link.question} />
        <Button asChild size="sm">
          <Link href={link.href} data-testid="coord-topic-answer">
            {link.text}
          </Link>
        </Button>
      </div>
    );
  }
  return (
    <div className="text-[13px]">
      <span className="line-clamp-3 [overflow-wrap:anywhere]" title={text}>
        {text}
      </span>
      {link &&
        (link.external ? (
          <a href={link.href} target="_blank" rel="noreferrer" className={LINK}>
            {link.text}
          </a>
        ) : (
          <Link href={link.href} className={LINK}>
            {link.text}
          </Link>
        ))}
    </div>
  );
}

function Reasons({ reasons }: { reasons: readonly SubprojectReason[] }) {
  return (
    <ul className="list-none space-y-3 p-0">
      {reasons.map((r) => (
        <li key={`${r.kind}:${r.refs?.[0]?.id ?? r.summary}`}>
          <Reason r={r} />
        </li>
      ))}
    </ul>
  );
}

/** What coord noted about a subproject at its last check; quick to read. */
interface Noted {
  reason: SubprojectReason;
  at: string | null;
}

/**
 * What one subproject waits for. coord works its own answer out when asked,
 * which takes up to half a minute; until then the note of its last check
 * stands here, so the first question can be answered at once.
 */
function WaitsFor({
  member,
  noted,
  keep,
  round,
  onMovedOn,
}: {
  member: TopicMember;
  noted: Noted | null;
  keep: KeptRead;
  round: number;
  onMovedOn: () => void;
}) {
  const id = member.subproject_id;
  const reading = useReading<{
    verdict: SubprojectVerdict;
    at: string;
  } | null>(
    () =>
      keep(`subproject:${id}`, async () => {
        const { verdict } = await fetchSubproject(
          id,
          COORD_DASHBOARD_POLL_OPTIONS
        );
        return verdict ? { verdict, at: new Date().toISOString() } : null;
      }),
    id,
    round
  );
  const movedOn =
    reading.state === "loaded" &&
    reading.value !== null &&
    MOVED_ON.includes(reading.value.verdict.headline);
  useEffect(() => {
    if (movedOn) onMovedOn();
  }, [movedOn, onMovedOn]);
  if (reading.state === "pending") {
    return (
      <div className="space-y-1.5" data-testid="coord-topic-waits-pending">
        {noted && <Reasons key="reasons" reasons={[noted.reason]} />}
        <p className="text-xs text-muted-foreground" role="status">
          {noted
            ? `${noted.at ? `Noted ${relativeTime(noted.at)}. ` : ""}Looking for more; this can take half a minute.`
            : "Reading what it is waiting for. This can take half a minute."}
        </p>
      </div>
    );
  }
  if (reading.state === "failed" || reading.value === null) {
    return (
      <div className="space-y-1.5">
        {noted && <Reasons key="reasons" reasons={[noted.reason]} />}
        <p
          className="text-xs text-amber-200"
          data-testid="coord-topic-waits-failed"
        >
          {noted
            ? `${noted.at ? `Noted ${relativeTime(noted.at)}. ` : ""}Whether there is more could not be read.`
            : "What it is waiting for could not be read. Its own page may say."}
        </p>
      </div>
    );
  }
  const { verdict, at } = reading.value;
  // The answer can be a few minutes old: another topic asked for it.
  const checked = `Checked ${relativeTime(at)}`;
  const now = deriveMemberHeadline(verdict);
  if (movedOn) {
    return (
      <p
        className="text-xs text-muted-foreground"
        data-testid="coord-topic-waits"
      >
        {checked}: it is now {now.label.toLowerCase()} and no longer holds this
        topic up.
      </p>
    );
  }
  const reasons = usefulReasons(verdict.reasons ?? []);
  const rest = reasons.length - REASONS_SHOWN;
  return (
    <div className="space-y-1.5" data-testid="coord-topic-waits">
      {verdict.headline !== member.headline && (
        <p className="text-xs text-muted-foreground">
          {checked}: it is now {now.label.toLowerCase()}.
        </p>
      )}
      {reasons.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {(verdict.reasons ?? []).length > 0
            ? "Could not find what it needs: coord did not read everything in it."
            : "coord gives no reason."}
        </p>
      ) : (
        <Reasons key="reasons" reasons={reasons.slice(0, REASONS_SHOWN)} />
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

/** The list of subprojects that need the operator, with coord's first note on
 *  each: one quick read for all of them. */
async function readNoted(): Promise<ReadonlyMap<string, Noted>> {
  const { items } = await fetchSubprojects(
    new URLSearchParams({ headline: "needs_you", limit: "100" }),
    COORD_DASHBOARD_POLL_OPTIONS
  );
  return new Map(
    items.flatMap((s) => {
      const [reason] = usefulReasons(s.top_reason ? [s.top_reason] : []);
      return reason ? [[s.id, { reason, at: s.verdict_as_of }] as const] : [];
    })
  );
}

function StuckSubprojects({
  t,
  members,
  noted,
  keep,
  round,
}: {
  t: TopicSummary;
  members: readonly TopicMember[];
  noted: ReadonlyMap<string, Noted> | null;
  keep: KeptRead;
  round: number;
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
      {isUnknown(stuck[0]!) && (
        <h3 className="text-xs font-semibold text-muted-foreground">
          Subprojects that could not be read
        </h3>
      )}
      <ul className="list-none space-y-4 p-0">
        {stuck.slice(0, MEMBERS_SHOWN).map((m, i) => {
          const note = noted?.get(m.subproject_id) ?? null;
          return (
            <li key={m.subproject_id} className="space-y-1.5">
              {!isUnknown(m) &&
                (i < Math.min(asked, MAX_ASKED) ? (
                  <WaitsFor
                    member={m}
                    noted={note}
                    keep={keep}
                    round={round}
                    onMovedOn={onMovedOn}
                  />
                ) : (
                  note && <Reasons reasons={[note.reason]} />
                ))}
              <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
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
            </li>
          );
        })}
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
  keep,
  round,
}: {
  t: TopicSummary;
  keep: KeptRead;
  /** Moves on when the operator asks for new answers. */
  round: number;
  /** How many other topics the same subproject holds up. */
  others: number;
}) {
  const { kind } = deriveTopicStatus(t);
  const stuckKind =
    kind === "needs_you" || kind === "stalled" || kind === "unknown";
  const reading = useReading(
    () =>
      stuckKind
        ? keep(`topic:${t.id}`, () =>
            fetchTopic(t.id, COORD_DASHBOARD_POLL_OPTIONS)
          )
        : Promise.resolve(null),
    `${t.id}:${stuckKind}`,
    round,
    true
  );
  // Beside the members, not after them.
  const noted = useReading(
    () =>
      kind === "needs_you"
        ? keep("noted", readNoted)
        : Promise.resolve<ReadonlyMap<string, Noted>>(new Map()),
    kind,
    round,
    true
  );
  const members =
    reading.state === "loaded" ? (reading.value?.members ?? null) : null;
  const reason = topicReason(t);
  const unread = t.unknown_members ?? 0;
  const total = t.subprojects_total;
  const facts = [
    total === null
      ? "How many subprojects it has is not known."
      : `${total} subproject${total === 1 ? "" : "s"}.`,
    isUnconfirmed(t) ? "Nobody has confirmed this topic yet." : "",
    others > 0
      ? `The same subproject also holds up ${others} other topic${others === 1 ? "" : "s"}.`
      : "",
    unread > 0 ? `${unread} of its subprojects could not be read.` : "",
    (t.subprojects_working ?? 0) > 0
      ? `${t.subprojects_working} being worked on now.`
      : "",
    t.last_activity_at
      ? `Last activity ${relativeTime(t.last_activity_at)}.`
      : "",
    t.last_rollup_as_of
      ? `Checked ${relativeTime(t.last_rollup_as_of)}.`
      : "Never checked yet.",
  ].filter(Boolean);
  return (
    <RecordDetail
      // What to do comes first; what the topic is about follows it.
      why={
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
          {members !== null && (
            <StuckSubprojects
              t={t}
              members={members}
              noted={noted.state === "loaded" ? noted.value : null}
              keep={keep}
              round={round}
            />
          )}
          {reason !== null && members === null && (
            <p className="line-clamp-4 text-[13px] [overflow-wrap:anywhere]">
              {reason.text}
            </p>
          )}
        </>
      }
      problems={
        <>
          {t.summary && <p>{t.summary}</p>}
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
