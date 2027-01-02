"use client";

/**
 * One project-wide setting as a list of choices: what is in force and who set
 * it, what EVERY choice does, what a costly change cannot undo, and the way
 * back. Both policy dials on `/admin/coord/plan-library/settings` are this
 * panel with their own words.
 *
 * It shows only what was READ (`useTenantFleetPolicyDial`). Three cases are
 * "unknown" and mark no choice: nothing was read, a write whose result could
 * not be read back, and a level this page does not know.
 *
 * Each choice has its own button rather than being a radio: arrow keys move
 * AND choose in a radio group, and here choosing is a project-wide write.
 */

import { useId, useRef, useState } from "react";
import { Check, Loader2, type LucideIcon } from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { RefreshButton } from "@/components/console";
import { shortReason } from "./shortReason";
import { cn } from "@/lib/utils";
import type { useTenantFleetPolicyDial } from "../../../_shared/useTenantFleetPolicyDial";

export interface PolicyChoice<L extends string> {
  level: L;
  label: string;
  /** What this choice does, in words. Always on screen. */
  effect: string;
  /** Set when the change costs something: asked before it is sent. */
  confirm?: { title: string; points: readonly string[]; action: string };
}

export interface PolicyChoicePanelProps<L extends string> {
  /** Prefix of every test id; the card itself is `<testId>-policy`. */
  testId: string;
  icon: LucideIcon;
  title: string;
  purpose: string;
  choices: readonly PolicyChoice<L>[];
  /** The level in force when nobody has chosen. */
  defaultLevel: L;
  /** How fast a change works and what going back does. */
  afterChange: string;
  dial: ReturnType<typeof useTenantFleetPolicyDial<L>>;
}

export function PolicyChoicePanel<L extends string>({
  testId,
  icon: Icon,
  title,
  purpose,
  choices,
  defaultLevel,
  afterChange,
  dial,
}: PolicyChoicePanelProps<L>) {
  const {
    policy,
    loading,
    waitingForProject,
    saving,
    error,
    readbackError,
    lastWrite,
  } = dial;
  const headingId = useId();
  /** The choice being confirmed; kept while the dialog closes, so its text does not blank. */
  const [asking, setAsking] = useState<PolicyChoice<L> | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [sending, setSending] = useState<L | null>(null);
  /** The last change sent from here, for its result line and the way back. */
  const [change, setChange] = useState<{
    from: L | null;
    to: L;
    accepted: boolean;
  } | null>(null);

  const choiceOf = (level: string | null | undefined) =>
    choices.find((c) => c.level === level);
  const labelOf = (level: string | null | undefined) =>
    choiceOf(level)?.label ?? level ?? "unknown";

  // Trimmed the way the servers that act on the level parse it.
  const served = policy?.effective_level.trim() ?? null;
  const unconfirmed = readbackError !== null;
  const canEdit = policy?.can_edit === true;
  const nobodyChose = policy?.resolved_scope === "none";
  // Nobody chose, yet the answer is not the default: the server does not know
  // this setting, so what it does is unknown.
  const serverTooOld = nobodyChose && served !== defaultLevel;
  const current = unconfirmed || serverTooOld ? undefined : choiceOf(served);
  const isDefault = served === defaultLevel;

  const setBy = (() => {
    if (!policy || !current) return null;
    const otherwise = isDefault
      ? "the same as the default"
      : `the default is ${labelOf(defaultLevel)}`;
    switch (policy.resolved_scope) {
      case "none":
        return "The default. Nobody has changed it.";
      case "tenant":
        return `Set for this project; ${otherwise}.`;
      case "system":
        return `Set for all projects; ${otherwise}. A choice here counts for this project only.`;
      default:
        return null;
    }
  })();

  /** One write at a time, even for two presses inside one render. */
  const inFlight = useRef(false);
  const sends = useRef(0);
  /** The button that opened the confirmation, for the keyboard on Cancel. */
  const asker = useRef<HTMLElement | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const send = async (choice: PolicyChoice<L>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    sends.current += 1;
    const from = current?.level ?? null;
    setSending(choice.level);
    setChange(null);
    const accepted = await dial.setLevel(choice.level);
    setChange({ from, to: choice.level, accepted });
    setSending(null);
    inFlight.current = false;
    // The pressed button is gone once its choice is in force.
    heading.current?.focus();
  };

  const choose = (level: string) => {
    const choice = choiceOf(level);
    if (!choice || saving) return;
    if (choice.confirm) {
      asker.current = document.activeElement as HTMLElement | null;
      setAsking(choice);
      setConfirmOpen(true);
    } else void send(choice);
  };

  const refresh = async () => {
    const began = inFlight.current ? null : sends.current;
    // A read from before a change went out says nothing about that change.
    if ((await dial.reload()) && began === sends.current) {
      setChange((c) => (c?.accepted ? c : null));
    }
  };

  const warning = "text-xs text-amber-200";

  return (
    <section
      className="flex flex-col gap-3 rounded-lg border border-border bg-card p-3 sm:p-4"
      aria-labelledby={headingId}
      data-testid={`${testId}-policy`}
    >
      <div className="space-y-1">
        <div className="flex items-start gap-2">
          <Icon
            className="mt-0.5 size-4 shrink-0 text-muted-foreground"
            aria-hidden
          />
          <h3
            ref={heading}
            id={headingId}
            tabIndex={-1}
            className="min-w-0 flex-1 text-sm font-semibold outline-none"
          >
            {title}:{" "}
            <span data-testid={`${testId}-effective`}>
              {sending
                ? "saving…"
                : (loading || waitingForProject) && !policy
                  ? "reading…"
                  : (current?.label ?? "unknown")}
            </span>
          </h3>
          <RefreshButton
            onRefresh={refresh}
            label={`Refresh: ${title}`}
            title="Reads again what is in force."
            data-testid={`${testId}-refresh`}
          />
        </div>
        {setBy && (
          <p className="text-xs" data-testid={`${testId}-set-by`}>
            {setBy}
          </p>
        )}
        <p className="text-xs text-muted-foreground">{purpose}</p>
      </div>

      {waitingForProject && (
        <p className={warning} data-testid={`${testId}-waiting`}>
          Waiting to learn which project is selected. If this stays, reload the
          page.
        </p>
      )}
      {error && (
        <p className={warning} data-testid={`${testId}-error`}>
          {policy && unconfirmed
            ? `The last refresh failed too (${shortReason(error)}).`
            : policy
              ? `The last refresh failed (${shortReason(error)}). This is what was read before it.`
              : `This setting could not be read (${shortReason(error)}), so what is in force is unknown. Press refresh.`}
        </p>
      )}
      {unconfirmed && (
        <p className={warning} data-testid={`${testId}-readback-error`}>
          {labelOf(lastWrite?.written_level)} was accepted, but what is in force
          could not be read afterwards ({shortReason(readbackError)}). Press
          refresh.
        </p>
      )}
      {policy && !unconfirmed && !choiceOf(served) && (
        <p className={warning} data-testid={`${testId}-unrecognised`}>
          It is set to &quot;{served}&quot;, which this page does not know. It
          works as Off until a choice is made here.
        </p>
      )}
      {serverTooOld && !unconfirmed && (
        <p className={warning} data-testid={`${testId}-no-row-unrecognised`}>
          Nobody has chosen, and the server answered {labelOf(served)} instead
          of the default, {labelOf(defaultLevel)}. It may be too old to know
          this setting, so what really happens is unknown.
        </p>
      )}
      {policy?.resolved_scope === "repo" && (
        <p className={warning} data-testid={`${testId}-overridden-by-repo`}>
          This answer came from a setting for one repository, not from this
          project, so a change here may not show.
        </p>
      )}
      {policy && !canEdit && (
        <p className="text-xs" data-testid={`${testId}-readonly`}>
          You can look but not change this: only an admin of this project can.
        </p>
      )}

      {loading && !policy ? (
        <Skeleton className="h-20 w-full" />
      ) : (
        <ul
          className={cn(
            "grid gap-x-4 gap-y-3",
            choices.length === 3 ? "lg:grid-cols-3" : "lg:grid-cols-2"
          )}
          aria-labelledby={headingId}
        >
          {choices.map((choice) => {
            const inForce = current?.level === choice.level;
            const action = inForce
              ? "Set for this project"
              : `Switch to ${choice.label}`;
            const effectId = `${headingId}-${choice.level}`;
            return (
              <li
                key={choice.level}
                className={cn(
                  "space-y-1 border-l-2 border-border pl-3",
                  inForce && "border-brand-primary"
                )}
                data-testid={`${testId}-choice-${choice.level}`}
              >
                <div className="flex min-h-8 flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-medium">
                    {choice.label}
                    {choice.level === defaultLevel && (
                      <span className="font-normal text-muted-foreground">
                        {" "}
                        (default)
                      </span>
                    )}
                  </span>
                  {inForce && (
                    <span className="inline-flex items-center gap-1 text-xs">
                      <Check className="size-3.5" aria-hidden />
                      In force
                    </span>
                  )}
                  {/* Set for all projects: it can still be fixed for this one. */}
                  {(!inForce || policy?.resolved_scope === "system") && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!canEdit || saving}
                      onClick={() => choose(choice.level)}
                      aria-label={`${action}: ${title}`}
                      aria-describedby={effectId}
                      data-testid={`${testId}-level-${choice.level}`}
                    >
                      {sending === choice.level && (
                        <Loader2
                          className="size-3.5 animate-spin"
                          aria-hidden
                        />
                      )}
                      {action}
                    </Button>
                  )}
                </div>
                <p id={effectId} className="text-xs text-muted-foreground">
                  {choice.effect}
                </p>
              </li>
            );
          })}
        </ul>
      )}

      <div role="status" className="empty:hidden">
        {change && !(unconfirmed && change.accepted) && (
          <div
            className="flex flex-wrap items-center gap-2 text-xs"
            data-testid={`${testId}-change`}
          >
            {!change.accepted ? (
              <span className="text-amber-200">
                The change to {labelOf(change.to)} was not confirmed. Press
                refresh to see what is in force.
              </span>
            ) : current?.level !== change.to ? (
              <span className="text-amber-200">
                {labelOf(change.to)} was saved, but {labelOf(served)} is in
                force.
              </span>
            ) : (
              <>
                <span>
                  {change.from === change.to
                    ? `${labelOf(change.to)} is now set for this project.`
                    : `Changed${change.from ? ` from ${labelOf(change.from)}` : ""} to ${labelOf(change.to)}.`}
                </span>
                {change.from && change.from !== change.to && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!canEdit || saving}
                    onClick={() => choose(change.from as L)}
                    data-testid={`${testId}-change-back`}
                  >
                    Change back to {labelOf(change.from)}
                  </Button>
                )}
              </>
            )}
          </div>
        )}
      </div>

      <p className="text-xs text-muted-foreground">{afterChange}</p>

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            asker.current?.focus();
            if (document.activeElement !== asker.current) {
              heading.current?.focus();
            }
          }}
          data-testid={`${testId}-confirm`}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{asking?.confirm?.title}</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <ul className="list-disc space-y-1 pl-4 text-left text-sm text-muted-foreground">
                {asking?.confirm?.points.map((point) => (
                  <li key={point}>{point}</li>
                ))}
              </ul>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid={`${testId}-confirm-cancel`}>
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                // The dialog fades out after it closes; a press then is not a yes.
                if (asking && confirmOpen) void send(asking);
              }}
              data-testid={`${testId}-confirm-apply`}
            >
              {asking?.confirm?.action}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
