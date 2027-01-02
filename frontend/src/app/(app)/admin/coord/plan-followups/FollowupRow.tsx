"use client";

/**
 * One follow-up: a line to scan by, and behind a press the whole note, where
 * it came from, the files it names, and what the operator can do about it.
 */

import { useState } from "react";
import Link from "next/link";
import { Copy, Play } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  NAVIGATION_ONLY_PROPS,
  RecordDetail,
  RecordRow,
  WAITING_AMBER,
  absoluteTime,
  relativeTime,
} from "@/components/console";
import { planTitle } from "../plans/planList";
import {
  FOLLOWUP_SIZE_LABELS,
  daysInState,
  formatAnchor,
  isStuck,
  type FollowupAnchor,
  type FollowupState,
  type OpenFollowup,
} from "./followupStatus";
import { daysText, followupInstructions, followupTitle } from "./followupText";
import { setFollowupResolution } from "./useFollowups";

const CLOSED_LABELS: Partial<Record<FollowupState, string>> = {
  fixed: "Fixed",
  already_fixed: "Already fixed",
  dismissed: "Closed without a fix",
};

const LINK = "underline underline-offset-2 [overflow-wrap:anywhere]";

export interface FollowupRowActions {
  /** Open the form for a new session; the instructions are on the clipboard. */
  onStart: () => void;
  /** It was closed without a fix, or put back under Not picked up. */
  onChanged: (followup: OpenFollowup, to: "dismissed" | "open") => void;
}

/** `owner/name#n` as its GitHub page, or `null` when it is not one. */
function prLink(pr: string): { href: string; text: string } | null {
  const m = /^([\w.-]+\/([\w.-]+))#([1-9]\d*)$/.exec(pr);
  return m
    ? {
        href: `https://github.com/${m[1]}/pull/${m[3]}`,
        text: `${m[2]} #${m[3]}`,
      }
    : null;
}

/** The file on GitHub's default branch, at its line when it has one. */
function fileHref({ repo, path, line_start, line_end }: FollowupAnchor) {
  const file = path.split("/").map(encodeURIComponent).join("/");
  const end = line_end && line_start && line_end > line_start ? line_end : null;
  const lines = line_start ? `#L${line_start}${end ? `-L${end}` : ""}` : "";
  return `https://github.com/${repo}/blob/HEAD/${file}${lines}`;
}

function PullRequest({ pr }: { pr: string }) {
  const link = prLink(pr);
  return link ? (
    <a
      href={link.href}
      className={LINK}
      target="_blank"
      rel="noreferrer"
      data-testid="coord-followup-pr"
    >
      {link.text}
    </a>
  ) : (
    <span data-testid="coord-followup-pr">{pr}</span>
  );
}

/** What happened to it, for one that is no longer waiting. */
function Outcome({ followup: f }: { followup: OpenFollowup }) {
  const pr = f.resolution_pr ?? null;
  if (f.state === "fixing") {
    const days = daysInState(f);
    const since =
      days === null
        ? "since an unknown time"
        : days < 1
          ? "since today"
          : `for ${daysText(days)}`;
    return (
      <p data-testid="coord-followup-fixing">
        Being fixed in{" "}
        {pr ? <PullRequest pr={pr} /> : "an unnamed pull request"}, {since}.
        {isStuck(f) &&
          " It has not landed, and nothing else picks this up while it is open."}
      </p>
    );
  }
  const closed = CLOSED_LABELS[f.state ?? "open"];
  if (!closed) return null;
  return (
    <div data-testid="coord-followup-resolution">
      <p>
        {closed}
        {pr && (
          <>
            {" in "}
            <PullRequest pr={pr} />
          </>
        )}
        {f.resolution_commit &&
          ` by commit ${f.resolution_commit.slice(0, 12)}`}
        {f.resolved_at && (
          <span title={absoluteTime(f.resolved_at)}>
            , {relativeTime(f.resolved_at)}
          </span>
        )}
      </p>
      {f.resolution_note && (
        <p className="whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]">
          {f.resolution_note}
        </p>
      )}
    </div>
  );
}

/** Closing and putting back both need a reason; without one nothing is sent. */
function ReasonForm({
  question,
  confirm,
  onConfirm,
  onCancel,
}: {
  question: string;
  confirm: string;
  onConfirm: (reason: string) => Promise<void>;
  onCancel: () => void;
}) {
  const [reason, setReason] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = async () => {
    const text = reason.trim();
    if (text === "" || sending) return;
    setSending(true);
    setError(null);
    try {
      await onConfirm(text);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setSending(false);
    }
  };
  return (
    <div className="space-y-2" data-testid="coord-followup-reason-form">
      <Textarea
        rows={2}
        autoFocus
        aria-label={question}
        placeholder={`${question} (required)`}
        // The store's own limit.
        maxLength={4000}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        data-testid="coord-followup-reason"
      />
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          onClick={() => void send()}
          disabled={sending || reason.trim() === ""}
          data-testid="coord-followup-reason-confirm"
        >
          {sending ? "Saving…" : confirm}
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel} disabled={sending}>
          Cancel
        </Button>
      </div>
      {error && (
        <p
          role="alert"
          className="text-destructive [overflow-wrap:anywhere]"
          data-testid="coord-followup-reason-error"
        >
          It was not saved: {error}
        </p>
      )}
    </div>
  );
}

function Actions({
  followup: f,
  onStart,
  onChanged,
}: { followup: OpenFollowup } & FollowupRowActions) {
  const [asking, setAsking] = useState(false);
  const [started, setStarted] = useState(false);
  const state = f.state ?? "open";

  const copy = async (): Promise<boolean> => {
    try {
      await navigator.clipboard.writeText(followupInstructions(f));
      return true;
    } catch {
      toast.error(
        "The browser did not allow copying. Select the note and copy it by hand."
      );
      return false;
    }
  };
  const copyOnly = async () => {
    if (await copy()) toast.success("Instructions copied.");
  };
  const copyAndStart = async () => {
    if (!(await copy())) return;
    toast.success("Instructions copied. Paste them as the prompt.");
    setStarted(true);
    onStart();
  };
  const change = async (to: "dismissed" | "open", reason: string) => {
    await setFollowupResolution(f.edge_id, to, reason);
    // The row stays on screen if the next read fails: do not leave the form.
    setAsking(false);
    onChanged(f, to);
  };

  if (asking) {
    const ask =
      state === "open"
        ? { question: "Why should this not be done?", confirm: "Close it" }
        : state === "fixing"
          ? {
              question: "Why will its pull request not fix it?",
              confirm: "Put it back",
            }
          : { question: "Why is it not done after all?", confirm: "Open it" };
    return (
      <ReasonForm
        {...ask}
        onConfirm={(reason) =>
          change(state === "open" ? "dismissed" : "open", reason)
        }
        onCancel={() => setAsking(false)}
      />
    );
  }

  const closed = state !== "open" && state !== "fixing";
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        {!closed && (
          <>
            <Button
              size="sm"
              onClick={() => void copyAndStart()}
              title="Copies the instructions and opens the form for a new session. Nothing starts until you confirm it there."
              data-testid="coord-followup-start"
            >
              <Play className="size-3.5" aria-hidden />
              Start a session…
            </Button>
            <Button
              {...NAVIGATION_ONLY_PROPS}
              size="sm"
              variant="outline"
              onClick={() => void copyOnly()}
              title="The note, its files and how to record the outcome, for a session that is already running"
              data-testid="coord-followup-copy"
            >
              <Copy className="size-3.5" aria-hidden />
              Copy instructions
            </Button>
          </>
        )}
        <Button
          size="sm"
          variant="outline"
          onClick={() => setAsking(true)}
          data-testid={
            state === "open"
              ? "coord-followup-dismiss"
              : "coord-followup-reopen"
          }
        >
          {state === "open"
            ? "Close without a fix…"
            : state === "fixing"
              ? "Put back…"
              : "Open again…"}
        </Button>
      </div>
      {started && (
        <p
          className="text-xs text-muted-foreground"
          data-testid="coord-followup-started"
        >
          The instructions are copied.{" "}
          {state === "open" &&
            "This stays under “Not picked up” until the session has a pull request for it."}
        </p>
      )}
    </div>
  );
}

function Origin({ followup: f }: { followup: OpenFollowup }) {
  const anchors = f.anchors ?? [];
  const title = planTitle(f.from_title, f.from_slug);
  return (
    <div className="space-y-1 text-xs text-muted-foreground">
      <p>
        Left behind by{" "}
        {f.from_kind === "plan" ? (
          <Link
            href={`/admin/coord/plans?q=${encodeURIComponent(f.from_slug)}`}
            className={LINK}
            data-testid="coord-followup-plan"
          >
            {title}
          </Link>
        ) : (
          title
        )}
        <span title={absoluteTime(f.created_at)}>
          , {relativeTime(f.created_at)}
        </span>
      </p>
      {anchors.length > 0 && (
        <ul data-testid="coord-followup-anchors">
          {anchors.map((a) => (
            <li key={`${a.repo}:${a.path}:${a.line_start ?? ""}`}>
              <a
                href={fileHref(a)}
                className={`font-mono ${LINK}`}
                target="_blank"
                rel="noreferrer"
                title={a.symbol ?? undefined}
                data-testid="coord-followup-anchor"
              >
                {formatAnchor(a)}
              </a>
            </li>
          ))}
        </ul>
      )}
      {anchors.length === 0 && (f.state ?? "open") === "open" && (
        <p data-testid="coord-followup-unanchored">
          It names no file, so the automatic clean-up skips it
          {f.unanchored_reason ? `: ${f.unanchored_reason}` : "."}
        </p>
      )}
    </div>
  );
}

/** The chip at the front: how long it waits, how long it is being fixed, or
 *  the day it was closed. */
function rowDate(f: OpenFollowup): { text: string; title: string } {
  const state = f.state ?? "open";
  if (state === "open") {
    return {
      text: daysText(f.age_days) ?? "age unknown",
      title: "How long it has waited",
    };
  }
  if (state === "fixing") {
    return {
      text: daysText(daysInState(f)) ?? "age unknown",
      title: "How long it has been in a pull request",
    };
  }
  return {
    text: f.resolved_at?.slice(0, 10) ?? "date unknown",
    title: "The day it was closed",
  };
}

/** The repositories it is about, by short name. */
function repoText(f: OpenFollowup): string | null {
  const names = new Set(
    (f.anchors ?? []).map((a) => a.repo.split("/").pop() ?? a.repo)
  );
  const [first] = names;
  if (first === undefined) return null;
  return names.size > 1 ? `${first} +${names.size - 1}` : first;
}

export function FollowupRow({
  followup: f,
  expanded,
  onToggle,
  showSize = true,
  ...actions
}: {
  followup: OpenFollowup;
  expanded: boolean;
  /** Off where every row in the list has the same size. */
  showSize?: boolean;
  onToggle: () => void;
} & FollowupRowActions) {
  const date = rowDate(f);
  const title = followupTitle(f.note);
  const pr = f.state === "fixing" ? (f.resolution_pr ?? null) : null;
  const repo = pr ? null : repoText(f);
  const closed = CLOSED_LABELS[f.state ?? "open"];
  return (
    <RecordRow
      data-testid="coord-followup"
      identity={<span title={date.title}>{date.text}</span>}
      label={<span title={title}>{title}</span>}
      // A row with a pull request or an outcome needs that width for its title.
      reason={
        (f.state ?? "open") === "open"
          ? planTitle(f.from_title, f.from_slug)
          : undefined
      }
      reasonTestId="coord-followup-from"
      status={
        <>
          {repo && (
            <span
              className="shrink-0 text-xs text-muted-foreground"
              data-testid="coord-followup-repo"
            >
              {repo}
            </span>
          )}
          {pr && (
            <Badge
              variant="outline"
              className={`text-[11px] ${isStuck(f) ? WAITING_AMBER : "text-muted-foreground"}`}
              title={
                isStuck(f) ? "It has not landed for over a week" : undefined
              }
              data-testid="coord-followup-pr-badge"
            >
              {prLink(pr)?.text ?? pr}
            </Badge>
          )}
          {closed && (
            <Badge
              variant="outline"
              className="text-[11px] text-muted-foreground"
            >
              {closed}
            </Badge>
          )}
          {showSize && f.size_class && !closed && (
            <Badge
              variant="outline"
              className="text-[11px]"
              data-testid="coord-followup-size"
            >
              {FOLLOWUP_SIZE_LABELS[f.size_class]}
            </Badge>
          )}
        </>
      }
      expanded={expanded}
      onToggle={onToggle}
    >
      <RecordDetail
        data-testid="coord-followup-detail"
        why={
          <div className="space-y-2">
            <p
              className="whitespace-pre-wrap [overflow-wrap:anywhere]"
              data-testid="coord-followup-note"
            >
              {f.note}
            </p>
            <Outcome followup={f} />
          </div>
        }
        actions={<Actions followup={f} {...actions} />}
        history={<Origin followup={f} />}
      />
    </RecordRow>
  );
}
