"use client";

/**
 * Your workspaces — which workspaces may use the signed-in user's computers.
 *
 * Plan `2026-11-07-pair-a-runner-once-to-the-account-and-reach-every-tenant`
 * Phase 3. Anyone can be added to a workspace without being asked, so a
 * workspace reaches a member's computers only after that member says yes here,
 * once, for all of them.
 *
 * Rules this section keeps:
 *  - Whatever could not be read is shown as unknown, with a way to retry; never
 *    as "no workspaces" or "not connected".
 *  - A choice whose answer was lost is not called saved or failed. The list is
 *    read again and the section says what it found.
 *  - Both choices are confirmed in a dialog, with a real click, and apply to the
 *    workspace the dialog opened on whatever the list does meanwhile.
 *  - Nothing promises that an allowed computer will connect, or when.
 */

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  CheckCircle2,
  CircleHelp,
  CircleOff,
  Clock,
  Info,
  Laptop,
  Loader2,
} from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { useAccountWorkspaces } from "@/hooks/useAccountWorkspaces";
import {
  canDecline,
  deviceStanding,
  hasConnected,
  needsAnswer,
  readFailureText,
  sortWorkspaces,
  workspaceLabel,
  workspaceName,
  workspaceShortName,
  type DeviceStanding,
} from "@/lib/account-workspaces";
import {
  setAccountWorkspaceUse,
  wroteNothing,
  type AccountWorkspace,
  type AccountWorkspaceWrite,
} from "@/lib/api/operations/accountWorkspaces";
import { AcceptWorkspaceDialog } from "./AcceptWorkspaceDialog";
import {
  ACCESS_ENDS,
  acceptedNotice,
  lostAnswerNotice,
  noticeIsCurrent,
  refusedNotice,
  showsChoice,
  withdrawnNotice,
  workspaceBasis,
  type Notice,
  type NoticeText,
  type Reread,
} from "./workspaceNotices";

/** `?section=workspaces` — where the "you have been given access" email lands. */
const SECTION_PARAM = "workspaces";

/** Waits before the 2nd and 3rd look at a choice whose answer was lost. */
const LOOK_AGAIN_MS = [2_000, 5_000];

interface PendingWrite {
  tenantId: string;
  accepted: boolean;
  /** The request is over, and the list is being read again. */
  checking: boolean;
}

/**
 * The choice a dialog is asking about. It keeps the workspace as it was when the
 * dialog opened, so a list read meanwhile cannot change which one is chosen.
 * A closed one is kept, so that its text stays put while the dialog fades out.
 */
interface Asking {
  open: boolean;
  accepted: boolean;
  workspace: AccountWorkspace;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function YourWorkspaces() {
  const {
    data,
    error,
    isFetching,
    refetch,
    dataUpdatedAt,
    watchForConnections,
  } = useAccountWorkspaces();
  const searchParams = useSearchParams();
  const sectionRef = useRef<HTMLElement>(null);
  const [writing, setWriting] = useState<PendingWrite | null>(null);
  const [asking, setAsking] = useState<Asking | null>(null);
  const [notices, setNotices] = useState<Record<string, Notice>>({});
  // A new object each time, so the same workspace can be landed on twice.
  const [landing, setLanding] = useState<{ tenantId: string } | null>(null);

  const settled = data !== undefined || error !== null;
  const linkedHere = searchParams?.get("section") === SECTION_PARAM;
  useEffect(() => {
    if (settled && linkedHere) {
      sectionRef.current?.scrollIntoView?.({ block: "start" });
    }
  }, [settled, linkedHere]);

  const rowOf = (rows: AccountWorkspace[] | undefined, tenantId: string) =>
    rows?.find((w) => w.tenant_id === tenantId);

  // A notice goes for good once what it was based on has changed.
  useEffect(() => {
    setNotices((all) => {
      const kept = Object.entries(all).filter(([id, notice]) =>
        noticeIsCurrent(notice, rowOf(data, id), dataUpdatedAt)
      );
      return kept.length === Object.keys(all).length
        ? all
        : Object.fromEntries(kept);
    });
  }, [data, dataUpdatedAt]);

  // Closing a dialog and re-sorting the list both drop the focus. Put it back
  // on the workspace, unless the user has moved on to something else.
  useEffect(() => {
    if (!landing) return;
    const target = sectionRef.current?.querySelector<HTMLElement>(
      `[data-landing="${CSS.escape(landing.tenantId)}"]`
    );
    const now = document.activeElement;
    if (
      !now ||
      now === document.body ||
      now.closest('[role="alertdialog"]') ||
      target?.contains(now)
    ) {
      target?.focus();
    }
  }, [landing]);

  const read = async () => {
    const result = await refetch();
    return {
      ...result,
      reread: (id: string): Reread =>
        result.isSuccess
          ? { read: true, row: rowOf(result.data, id) }
          : { read: false },
    };
  };

  const choose = async (w: AccountWorkspace, accepted: boolean) => {
    const id = w.tenant_id;
    setWriting({ tenantId: id, accepted, checking: false });
    setNotices(({ [id]: _replaced, ...others }) => others);

    let write: AccountWorkspaceWrite | null = null;
    let refused: unknown = null;
    try {
      write = await setAccountWorkspaceUse(id, accepted);
      if (accepted) watchForConnections();
    } catch (err) {
      if (wroteNothing(err)) refused = err;
    }

    setWriting({ tenantId: id, accepted, checking: true });
    let seen = await read();
    if (!write && !refused) {
      // The choice may still be on its way in, so one look is not enough.
      for (const ms of LOOK_AGAIN_MS) {
        const now = seen.reread(id);
        if (now.read && showsChoice(accepted, now.row)) break;
        await wait(ms);
        seen = await read();
      }
    }

    const reread = seen.reread(id);
    // Saved after all: as after an answered yes, a computer may now connect.
    const foundSaved =
      !write && !refused && reread.read && showsChoice(accepted, reread.row);
    if (accepted && foundSaved) watchForConnections();
    let said: NoticeText;
    if (refused) said = refusedNotice(accepted, refused);
    else if (!write) said = lostAnswerNotice(accepted, reread);
    else if (accepted) said = acceptedNotice(workspaceName(w), reread);
    else said = withdrawnNotice(w, write);

    const notice: Notice = {
      ...said,
      label: workspaceLabel(w),
      basis: workspaceBasis(rowOf(seen.data, id)),
      // Without a new list the notice may already be out of date.
      unreadSince: reread.read ? undefined : seen.dataUpdatedAt,
    };
    setNotices((all) => ({ ...all, [id]: notice }));
    setWriting(null);
    setLanding({ tenantId: id });
  };

  // Its state and computers as last read while the dialog is open, then as it
  // closed. The name stays the one that was asked about.
  const askedNow =
    (asking?.open && rowOf(data, asking.workspace.tenant_id)) ||
    asking?.workspace;
  const asked = asking &&
    askedNow && {
      ...asking.workspace,
      state: askedNow.state,
      devices: askedNow.devices,
    };
  const closeDialog = (confirmed: boolean) => {
    if (!asking?.open || !asked) return;
    const { accepted } = asking;
    setAsking({ open: false, accepted, workspace: asked });
    setLanding({ tenantId: asked.tenant_id });
    if (confirmed) void choose(asked, accepted);
  };

  const workspaces = data ? sortWorkspaces(data) : [];
  const waiting = workspaces.filter(needsAnswer).length;
  const noComputers =
    workspaces.length > 0 && workspaces.every((w) => w.devices.length === 0);
  const currentNotice = (id: string) => {
    const notice = notices[id];
    return notice && noticeIsCurrent(notice, rowOf(data, id), dataUpdatedAt)
      ? notice
      : undefined;
  };
  // About a workspace with no card left to say it on.
  const cardless = Object.keys(notices).filter(
    (id) => !rowOf(data, id) && currentNotice(id)
  );

  const askedLabel = asked ? workspaceLabel(asked) : "";
  const leaving = asked?.devices.filter((d) => d.connected) ?? [];
  const declining = asked ? canDecline(asked) : false;

  return (
    <section
      ref={sectionRef}
      className="rounded-lg border border-border scroll-mt-4"
      aria-labelledby="your-workspaces-heading"
      data-content-role="section"
      data-content-label="your workspaces"
      data-ui-bridge-id="account.workspaces"
    >
      <div className="px-4 py-3 border-b border-border bg-muted/50">
        <h3
          id="your-workspaces-heading"
          className="text-sm font-medium flex flex-wrap items-center gap-2"
        >
          <Laptop className="size-4" />
          Your workspaces
          {waiting > 0 && (
            <Badge data-ui-bridge-id="account.workspaces.waiting">
              {waiting} waiting for you
            </Badge>
          )}
        </h3>
        <p className="text-xs text-muted-foreground">
          Choose which workspaces can use your computers.
        </p>
      </div>

      <div className="p-4 space-y-4">
        {error && (
          <Alert variant="warning" data-ui-bridge-id="account.workspaces.error">
            <AlertTriangle className="size-4" />
            <AlertTitle className="leading-normal">
              {data
                ? "This list may be out of date"
                : "We can't show your workspaces right now"}
            </AlertTitle>
            <AlertDescription className="space-y-3">
              <p>
                {readFailureText(error)}{" "}
                {!data &&
                  "Your workspaces and computers may be working normally."}
              </p>
              <Button
                variant="outline"
                size="sm"
                disabled={isFetching}
                onClick={() => void refetch()}
                data-ui-bridge-id="account.workspaces.retry"
              >
                {isFetching && <Loader2 className="size-3.5 animate-spin" />}
                {isFetching ? "Trying again…" : "Try again"}
              </Button>
            </AlertDescription>
          </Alert>
        )}

        {!settled && (
          <div
            role="status"
            aria-label="Loading your workspaces"
            className="space-y-3"
            data-ui-bridge-id="account.workspaces.loading"
          >
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-24 w-full" />
          </div>
        )}

        {/* Always mounted, so a screen reader announces what appears in it. */}
        <div
          role="status"
          className={cardless.length > 0 ? "space-y-2" : "mb-0"}
          data-ui-bridge-id="account.workspaces.result"
        >
          {cardless.map((id) => {
            const { label, text, tone } = notices[id]!;
            return (
              <div
                key={id}
                tabIndex={-1}
                data-landing={id}
                className={LANDING_CLASS}
              >
                <NoticeLine notice={{ tone, text: `${label}: ${text}` }} />
              </div>
            );
          })}
        </div>

        {data?.length === 0 && (
          <p
            className="text-sm text-muted-foreground"
            data-ui-bridge-id="account.workspaces.empty"
          >
            You are not a member of any workspace yet.
          </p>
        )}

        {noComputers && (
          <p
            className="text-sm text-muted-foreground"
            data-ui-bridge-id="account.workspaces.no-computers"
          >
            None of your computers is signed in to your account yet. When one
            is, it appears here.
          </p>
        )}

        {workspaces.length > 0 && (
          <ul className="space-y-3">
            {workspaces.map((w) => (
              <WorkspaceCard
                key={w.tenant_id}
                workspace={w}
                notice={currentNotice(w.tenant_id)}
                writing={writing?.tenantId === w.tenant_id ? writing : null}
                disabled={writing !== null}
                onAccept={() =>
                  setAsking({ open: true, accepted: true, workspace: w })
                }
                onWithdraw={() =>
                  setAsking({ open: true, accepted: false, workspace: w })
                }
              />
            ))}
          </ul>
        )}
      </div>

      <AcceptWorkspaceDialog
        open={asking?.open === true && asking.accepted}
        label={askedLabel}
        onCancel={() => closeDialog(false)}
        onConfirm={() => closeDialog(true)}
      />

      <ConfirmDestructiveDialog
        open={asking?.open === true && !asking.accepted}
        onOpenChange={(open) => {
          if (!open) closeDialog(false);
        }}
        title={
          <span className="break-words">
            {declining
              ? `Keep ${askedLabel} off your computers?`
              : `Stop using ${askedLabel} on your computers?`}
          </span>
        }
        description={
          declining
            ? "It will not be able to use any of your computers, including ones you add later. You stay a member, and you can turn this on at any time."
            : asked?.state === "membership_ended"
              ? "It will not be able to use any of your computers. You are no longer a member, so you can only turn this back on if you are added again."
              : asked?.state === "membership_start_unknown"
                ? "It will not be able to use any of your computers. You have no role in it, so you can only turn this back on once one of its administrators gives you one."
                : asked?.state === "withdrawn"
                  ? // Said for a home workspace without a role too, which reads the same.
                    "It will not be able to use any of your computers. You can turn this back on while you have a role in it."
                  : "It will not be able to use any of your computers, including ones you add later. You stay a member, and you can turn this back on at any time."
        }
        confirmLabel={declining ? "Keep it off" : "Stop using"}
        onConfirm={() => closeDialog(true)}
        testId="account-workspace-withdraw"
      >
        {leaving.length > 0 ? (
          <>
            <p>
              {leaving.length === 1
                ? "This computer will disconnect:"
                : `These ${leaving.length} computers will disconnect:`}
            </p>
            <ul className="list-disc pl-5 max-h-40 overflow-y-auto break-words">
              {leaving.map((d) => (
                <li key={d.device_id}>{d.name}</li>
              ))}
            </ul>
            <p className="text-muted-foreground">{ACCESS_ENDS}</p>
          </>
        ) : (
          <p>None of your computers is connected to it right now.</p>
        )}
      </ConfirmDestructiveDialog>
    </section>
  );
}

function StateBadge({ workspace: w }: { workspace: AccountWorkspace }) {
  if (needsAnswer(w)) return <Badge>Waiting for you</Badge>;
  switch (w.state) {
    case "live":
      return <Badge variant="success">In use</Badge>;
    case "withdrawn":
      return hasConnected(w) ? (
        <Badge variant="warning">Off, but connected</Badge>
      ) : (
        <Badge variant="secondary">Not in use</Badge>
      );
    case "membership_start_unknown":
      return <Badge variant="warning">Needs a role</Badge>;
    case "membership_ended":
      return <Badge variant="warning">No longer a member</Badge>;
    default:
      return <Badge variant="outline">Unknown</Badge>;
  }
}

/** The one line saying where this workspace stands and what a yes does. */
function explanation(w: AccountWorkspace): ReactNode {
  const name = workspaceName(w);
  const already = hasConnected(w)
    ? "It is already connected to at least one of your computers. "
    : "";
  switch (w.state) {
    case "awaiting_acceptance":
      return `You were added to this workspace. ${already}Accepting lets its team see all your computers, now and later, and run work on them. Accept only if you trust ${name}.`;
    case "lapsed":
      // Only a yes given on this page or on a computer was the user's own.
      return `${
        w.accepted_via === "web" || w.accepted_via === "runner"
          ? "You accepted this before"
          : "This was turned on for you before"
      }, but your role in the workspace has changed since. ${already}Accepting lets its team see all your computers, now and later, and run work on them.`;
    case "live":
      return null;
    case "withdrawn":
      // Connecting a computer by hand does not turn the workspace back on.
      return hasConnected(w)
        ? "You turned this off, but it is connected to at least one of your computers again. Stop using it to disconnect them."
        : "You turned this off for all your computers.";
    case "membership_start_unknown":
      if (hasConnected(w)) {
        return "You have no role in this workspace, but it is still connected to at least one of your computers. Stop using it to disconnect them, or ask one of its administrators to give you a role.";
      }
      return "You have no role in this workspace, so it cannot be turned on for your computers. Ask one of its administrators to give you a role, then come back here.";
    case "membership_ended":
      return hasConnected(w)
        ? "You are no longer a member of this workspace, but it is still connected to your computers. Stop using it to disconnect them."
        : "You are no longer a member of this workspace, but your earlier permission is still on record. Stop using it to take that back.";
    default:
      return "We can't tell whether this workspace can use your computers. Reload the page to check again.";
  }
}

function WorkspaceCard({
  workspace: w,
  notice,
  writing,
  disabled,
  onAccept,
  onWithdraw,
}: {
  workspace: AccountWorkspace;
  notice: Notice | undefined;
  writing: PendingWrite | null;
  disabled: boolean;
  onAccept: () => void;
  onWithdraw: () => void;
}) {
  const name = workspaceName(w);
  const label = workspaceLabel(w);
  const shortName = workspaceShortName(w);
  const text = explanation(w);
  const canAccept = needsAnswer(w) || w.state === "withdrawn";
  // A computer can be connected without a yes here (someone connected it by
  // hand), so what is connected can always be disconnected. An invitation can be
  // turned down, or it would wait for an answer for good.
  const declining = canDecline(w);
  const canWithdraw =
    declining ||
    w.state === "live" ||
    w.state === "membership_ended" ||
    hasConnected(w);

  return (
    <li
      tabIndex={-1}
      data-landing={w.tenant_id}
      className={`rounded-md border p-4 space-y-3 ${LANDING_CLASS} ${
        needsAnswer(w) ? "border-primary" : "border-border"
      }`}
      aria-label={label}
      data-content-role="list-item"
      data-content-label={`workspace ${label}`}
      data-workspace-state={w.state}
      data-ui-bridge-id={`account.workspaces.row.${w.tenant_id}`}
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <h4 className="min-w-0 break-words text-sm font-medium">{name}</h4>
        {shortName && (
          <span className="min-w-0 break-all text-xs text-muted-foreground">
            {shortName}
          </span>
        )}
        <StateBadge workspace={w} />
      </div>

      {text && <p className="text-sm text-muted-foreground">{text}</p>}

      {w.devices.length > 0 && (
        <ul className="space-y-2" aria-label={`Your computers in ${label}`}>
          {w.devices.map((d) => (
            <li
              key={d.device_id}
              className="grid gap-x-4 gap-y-0.5 text-sm sm:grid-cols-[minmax(0,18rem)_1fr] sm:items-baseline"
            >
              <span className="min-w-0 break-all">{d.name}</span>
              <Standing standing={deviceStanding(w, d)} />
            </li>
          ))}
        </ul>
      )}

      {(canAccept || canWithdraw) && (
        <div className="flex flex-wrap gap-2">
          {canAccept && (
            <Button
              size="sm"
              variant={needsAnswer(w) ? "default" : "outline"}
              className="h-auto min-h-8 whitespace-normal"
              disabled={disabled}
              aria-label={`Use ${label} on all my computers`}
              onClick={onAccept}
              data-ui-bridge-id={`account.workspaces.accept.${w.tenant_id}`}
            >
              {writing?.accepted === true && (
                <Loader2 className="size-3.5 animate-spin" />
              )}
              {writing?.accepted === true
                ? writing.checking
                  ? "Checking…"
                  : "Saving…"
                : "Use on all my computers"}
            </Button>
          )}
          {canWithdraw && (
            <Button
              size="sm"
              variant="outline"
              className="h-auto min-h-8 whitespace-normal"
              disabled={disabled}
              aria-label={
                declining
                  ? `Keep ${label} off my computers`
                  : `Stop using ${label} on my computers`
              }
              onClick={onWithdraw}
              data-ui-bridge-id={`account.workspaces.withdraw.${w.tenant_id}`}
            >
              {writing?.accepted === false && (
                <Loader2 className="size-3.5 animate-spin" />
              )}
              {writing?.accepted === false
                ? writing.checking
                  ? "Checking…"
                  : declining
                    ? "Saving…"
                    : "Disconnecting…"
                : declining
                  ? "Keep off my computers"
                  : "Stop using on my computers"}
            </Button>
          )}
        </div>
      )}

      {/* Always mounted, so a screen reader announces what appears in it. */}
      <div
        role="status"
        className={notice ? undefined : "-mt-3"}
        data-ui-bridge-id={`account.workspaces.result.${w.tenant_id}`}
      >
        {notice && <NoticeLine notice={notice} />}
      </div>
    </li>
  );
}

const LANDING_CLASS =
  "outline-none focus-visible:ring-2 focus-visible:ring-ring";

const STANDING_ICON = {
  connected: { Icon: CheckCircle2, className: "text-success" },
  allowed: { Icon: Clock, className: "text-info" },
  off: { Icon: CircleOff, className: "text-muted-foreground" },
  unknown: { Icon: CircleHelp, className: "text-warning" },
} as const;

function Standing({ standing }: { standing: DeviceStanding }) {
  const { Icon, className } = STANDING_ICON[standing.kind];
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
      <Icon className={`size-3.5 shrink-0 ${className}`} aria-hidden />
      {standing.text}
    </span>
  );
}

const NOTICE_ICON = {
  success: { Icon: CheckCircle2, className: "text-success" },
  warning: { Icon: Info, className: "text-warning" },
  failure: { Icon: AlertTriangle, className: "text-destructive" },
} as const;

function NoticeLine({ notice }: { notice: NoticeText }) {
  const { Icon, className } = NOTICE_ICON[notice.tone];
  return (
    <p className="flex items-start gap-2 text-sm">
      <Icon className={`mt-0.5 size-4 shrink-0 ${className}`} aria-hidden />
      <span className="min-w-0 break-words">{notice.text}</span>
    </p>
  );
}
