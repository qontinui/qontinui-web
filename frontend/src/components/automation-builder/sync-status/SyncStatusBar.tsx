"use client";

/**
 * The top of every automation-builder page: is what I just changed saved, and
 * if not, why, is it safe, and what do I do?
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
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
import { useLeaveGuard } from "@/hooks/use-leave-guard";
import { getProjectLoader, type LoadingContext } from "@/lib/project";
import {
  syncCoordinator,
  type ChoiceResult,
  type SyncStatus,
} from "@/lib/sync";
import { cn } from "@/lib/utils";
import { useAutomationStore } from "@/stores/automation";
import {
  describeNotices,
  describeSync,
  keptText,
  type NoticeAction,
  type SyncNotice,
  type SyncView,
} from "./sync-view";

const BUILDER_PATH = "/automation-builder";

const ROW = "flex min-h-8 flex-wrap items-center gap-x-3 gap-y-1 px-6 py-1";
const PROBLEM = "bg-warning/10 text-foreground";

/** How long leaving waits for a running save before it asks. */
const SAVE_BEFORE_ASKING_MS = 3_000;

const LINES = {
  loading: "Loading project…",
  switching: "Saving before switching…",
  "no-project": "No project open. Changes here are not saved.",
} as const;

const isProblem = (view: SyncView) =>
  view.kind === "failed" || view.kind === "load-failed";

const lineText = (view: SyncView): string =>
  "text" in view ? view.text : LINES[view.kind];

/** What each choice does, and what is lost when no copy can be kept. */
const CHOICES = {
  "keep-mine": {
    choose: (options?: { withoutCopy: boolean }) =>
      syncCoordinator.keepLocalEdits(options),
    lost: "The other version",
    goOn: "Keep mine anyway",
  },
  "load-other": {
    choose: (options?: { withoutCopy: boolean }) =>
      syncCoordinator.loadServerVersion(options),
    lost: "Your version",
    goOn: "Load the other version anyway",
  },
  "use-leftover": {
    choose: (options?: { withoutCopy: boolean }) =>
      syncCoordinator.useLeftover(options),
    lost: "The version that is open now",
    goOn: "Use the other tab's work anyway",
  },
  "keep-current": {
    choose: (options?: { withoutCopy: boolean }) =>
      syncCoordinator.declineLeftover(options),
    lost: "The other tab's work",
    goOn: "Keep the current version anyway",
  },
  restore: {
    choose: (options?: { withoutCopy: boolean }) =>
      syncCoordinator.restoreDropped(options),
    lost: "The version that is open now",
    goOn: "Restore anyway",
  },
} satisfies Partial<
  Record<
    NoticeAction,
    {
      choose: (options?: { withoutCopy: boolean }) => Promise<ChoiceResult>;
      lost: string;
      goOn: string;
    }
  >
>;
type Choice = keyof typeof CHOICES;

function sayThatItFailed(choice: Choice): void {
  if (choice === "load-other") {
    toast.error("The other version could not be loaded", {
      description: "Your changes are still here.",
    });
  } else if (choice === "restore") {
    toast.error("The kept version could not be restored", {
      description: "Nothing has changed.",
    });
  } else if (choice === "use-leftover" || choice === "keep-current") {
    toast.error("That did not work", {
      description: "Nothing has changed. Choose again in a moment.",
    });
  } else if (syncCoordinator.getStatus().state === "conflict") {
    toast.error("Your version is not saved yet", {
      description: "Choose again in a moment.",
    });
  }
}

/** What a screen reader hears: a failure, each notice, and the end of trouble. */
function useAnnouncement(view: SyncView, notices: SyncNotice[]): string {
  const [announcement, setAnnouncement] = useState("");
  const hadProblem = useRef(false);
  const problem = isProblem(view) || notices.some(({ problem }) => problem);
  const line = lineText(view);
  const settled = view.kind === "saved";
  const news = [
    ...(isProblem(view) ? [line] : []),
    ...notices.map(({ text }) => text),
  ].join(" ");
  useEffect(() => {
    if (!problem && hadProblem.current && settled) {
      hadProblem.current = false;
      setAnnouncement([line, news].filter(Boolean).join(". "));
      return;
    }
    if (problem) hadProblem.current = true;
    if (news) setAnnouncement(news);
  }, [problem, settled, line, news]);
  return announcement;
}

export function SyncStatusBar() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const loader = getProjectLoader();
  const [status, setStatus] = useState<SyncStatus>(() =>
    syncCoordinator.getStatus()
  );
  const [loading, setLoading] = useState<LoadingContext>(() =>
    loader.getContext()
  );
  useEffect(() => syncCoordinator.subscribe(setStatus), []);
  useEffect(() => loader.subscribe(setLoading), [loader]);
  const projectName = useAutomationStore((state) => state.projectName);
  const storeProjectId = useAutomationStore((state) => state.projectId);

  const now = new Date();
  const view = describeSync({
    status,
    loading: loading.state,
    localUnreadable: loading.localUnreadable,
    requestedProjectId: searchParams?.get("project") ?? storeProjectId,
    now,
  });
  const notices = status.projectId === null ? [] : describeNotices(status, now);
  const announcement = useAnnouncement(view, notices);
  // A copy is written within a moment of an edit, so this is said only where
  // the save will not follow just as soon, or no copy ever can. A failed save
  // says it by itself.
  const onlyInThisTab =
    status.hasUnsavedEdits &&
    !status.keptLocally &&
    view.kind !== "failed" &&
    (status.storageRefused || notices.some(({ problem }) => problem));

  const [busy, setBusy] = useState(false);
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await action();
    } finally {
      setBusy(false);
    }
  };

  // Leaving with unsaved edits
  const [leaveAnswer, setLeaveAnswer] = useState<
    ((leave: boolean) => void) | null
  >(null);
  const askToLeave = useCallback(
    () =>
      new Promise<boolean>((resolve) => {
        setLeaveAnswer(() => (leave: boolean) => {
          setLeaveAnswer(null);
          resolve(leave);
        });
      }),
    []
  );
  const guard = useMemo(
    () => ({
      // Saved within a moment, there is nothing left to ask about.
      ask: async () =>
        (await Promise.race([
          syncCoordinator.saveNow(),
          new Promise<false>((resolve) =>
            setTimeout(() => resolve(false), SAVE_BEFORE_ASKING_MS)
          ),
        ])) || askToLeave(),
      navigate: (href: string) => router.push(href),
      staysHere: (url: URL) =>
        url.pathname === BUILDER_PATH ||
        url.pathname.startsWith(`${BUILDER_PATH}/`),
    }),
    [askToLeave, router]
  );
  useLeaveGuard(status.hasUnsavedEdits, "Leave without saving?", guard);

  const signIn = async () => {
    // Signing in leaves the page: the edits must be in the local copy first.
    if (!(await syncCoordinator.keepLocally()) && !(await askToLeave())) return;
    const query = searchParams?.toString();
    const here = `${pathname ?? BUILDER_PATH}${query ? `?${query}` : ""}`;
    router.push(`/login?next=${encodeURIComponent(here)}`);
  };

  // Kept while the dialog closes, so that its words stay until it is gone.
  const [notKept, setNotKept] = useState<Choice>("load-other");
  const [confirmingLoss, setConfirmingLoss] = useState(false);
  const choose = async (choice: Choice, withoutCopy = false) => {
    const result = await CHOICES[choice].choose(
      withoutCopy ? { withoutCopy } : undefined
    );
    if (result === "not-kept") {
      setNotKept(choice);
      setConfirmingLoss(true);
    } else if (result === "failed") {
      sayThatItFailed(choice);
    }
  };
  const [confirmingServer, setConfirmingServer] = useState(false);
  const deleteKept = async () => {
    if (await syncCoordinator.deleteDropped()) return;
    toast.error("The kept version could not be deleted");
  };
  const act = (action: NoticeAction) => {
    if (action === "try-again") return syncCoordinator.saveNow();
    if (action === "check-again") return syncCoordinator.checkVersion();
    if (action === "delete-kept") return deleteKept();
    return choose(action);
  };

  // The main page shows the project's name in its own header.
  const showName = status.projectId !== null && pathname !== BUILDER_PATH;

  return (
    <div
      data-ui-bridge-id="automation-builder-sync-status"
      data-sync-state={view.kind}
      className="shrink-0 border-b border-border-default text-sm text-text-muted"
    >
      <div className={cn(ROW, isProblem(view) && PROBLEM)}>
        {showName && (
          <span className="max-w-xs truncate font-medium text-foreground">
            {projectName}
          </span>
        )}
        <span data-ui-bridge-id="automation-builder-sync-status-text">
          {lineText(view)}
        </span>
        {onlyInThisTab && <span>{keptText(false)}</span>}

        {view.kind === "load-failed" && loading.projectId && (
          <Button
            size="sm"
            variant="outline"
            className="h-6"
            data-ui-bridge-id="automation-builder-sync-status-load-again"
            onClick={() =>
              void loader.load(loading.projectId!, { force: true })
            }
          >
            Load again
          </Button>
        )}
        {view.kind === "load-failed" && view.canOpenServer && (
          <Button
            size="sm"
            variant="outline"
            className="h-6"
            data-ui-bridge-id="automation-builder-sync-status-open-server"
            onClick={() => setConfirmingServer(true)}
          >
            Open the server&apos;s version
          </Button>
        )}

        {view.kind === "failed" && (
          <>
            {view.action === "sign-in" && (
              <Button
                size="sm"
                variant="outline"
                className="h-6"
                data-ui-bridge-id="automation-builder-sync-status-sign-in"
                onClick={() => void signIn()}
              >
                Sign in
              </Button>
            )}
            {view.action === "wait-online" && (
              <span>Saves when you are back online.</span>
            )}
            {view.action === "try-again" && (
              <Button
                size="sm"
                variant="outline"
                className="h-6"
                disabled={busy || status.state === "saving"}
                data-ui-bridge-id="automation-builder-sync-status-try-again"
                onClick={() => void run(() => syncCoordinator.saveNow())}
              >
                Try again
              </Button>
            )}
            <span>{view.kept}</span>
          </>
        )}
      </div>

      {notices.map(({ id, text, problem, actions }) => (
        <div
          key={id}
          data-ui-bridge-id={`automation-builder-sync-status-${id}`}
          className={cn(ROW, problem && PROBLEM)}
        >
          <span>{text}</span>
          {actions.map(({ action, label }) => (
            <Button
              key={action}
              size="sm"
              variant="outline"
              className="h-6"
              disabled={busy || status.state === "saving"}
              data-ui-bridge-id={`automation-builder-sync-status-${action}`}
              onClick={() => void run(() => act(action))}
            >
              {label}
            </Button>
          ))}
        </div>
      ))}
      <span role="status" aria-live="polite" className="sr-only">
        {announcement}
      </span>

      <AlertDialog open={confirmingServer} onOpenChange={setConfirmingServer}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Open the server&apos;s version?</AlertDialogTitle>
            <AlertDialogDescription>
              This computer may hold unsaved work of this project, which cannot
              be read. If you open the server&apos;s version, that work may be
              lost.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (!loading.projectId) return;
                void loader.load(loading.projectId, {
                  force: true,
                  withoutLocalWork: true,
                });
              }}
            >
              Open the server&apos;s version
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirmingLoss} onOpenChange={setConfirmingLoss}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Go on without a copy?</AlertDialogTitle>
            <AlertDialogDescription>
              {CHOICES[notKept].lost} of “{projectName}” could not be kept on
              this computer. If you go on, it is lost.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => void run(() => choose(notKept, true))}
            >
              {CHOICES[notKept].goOn}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={leaveAnswer !== null}
        onOpenChange={(open) => {
          if (!open) leaveAnswer?.(false);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Leave without saving?</AlertDialogTitle>
            <AlertDialogDescription>
              Your latest changes in “{projectName}” are not saved.{" "}
              {keptText(status.keptLocally)}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Stay</AlertDialogCancel>
            <AlertDialogAction onClick={() => leaveAnswer?.(true)}>
              Leave without saving
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
