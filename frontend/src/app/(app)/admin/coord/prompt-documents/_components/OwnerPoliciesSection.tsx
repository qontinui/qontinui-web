"use client";

import { useCallback, useRef, useState } from "react";
import { Copy, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  copyPoliciesFromOwner,
  fetchOwnerCopyStatus,
} from "@/lib/api/operations/coordPromptDocuments";
import {
  useFirstPinnedRead,
  useSendTimePin,
} from "../../_shared/useSendTimePin";
import { pinForWrite } from "../_hooks/usePageWriteGuard";
import { useRequiredPageWriteGuard } from "../_hooks/usePageWriteGuardContext";
import {
  copyEffect,
  copyFailure,
  documentsToCopy,
  ownerCopySummary,
  type OwnerCopyStatus,
  wasRefused,
} from "../_lib/ownerCopy";

const messageOf = (err: unknown) =>
  err instanceof Error ? err.message : String(err);

/**
 * Whether this project follows its owner's policies, and the one action that
 * makes it (plan
 * `2026-12-29-a-new-project-starts-with-the-owners-current-policies`).
 *
 * It shows nothing while it does not know: most projects do not follow anyone,
 * and a coord without the door answers a 404. A failed read is therefore not
 * announced here either; the list below says when coord is unreachable.
 *
 * The dialog confirms the exact list coord compared. Its token goes back with
 * the click, and coord refuses it when a policy has moved since.
 */
export function OwnerPoliciesSection({ onCopied }: { onCopied: () => void }) {
  const { resolvePin, writeAllowed } = useRequiredPageWriteGuard();
  const sendPin = useSendTimePin(resolvePin);
  const [status, setStatus] = useState<OwnerCopyStatus | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const request = useRef(0);

  const load = useCallback(async () => {
    const mine = ++request.current;
    try {
      const next = await fetchOwnerCopyStatus(sendPin());
      if (mine === request.current) setStatus(next);
      return next;
    } catch {
      // Keep what is shown: a dialog must not vanish with its refusal.
      return null;
    }
  }, [sendPin]);
  useFirstPinnedRead(sendPin, () => void load());

  const summary = status && ownerCopySummary(status);
  if (!status || !summary) return null;
  const pending = documentsToCopy(status);
  const canCopy = status.can_copy && pending.length > 0;

  const review = async () => {
    setBusy(true);
    setRefusal(null);
    // What the dialog lists is read now, not when the page was opened.
    const fresh = await load();
    setBusy(false);
    if (fresh?.can_copy) setOpen(true);
    else toast.error("The policies could not be compared. Try again.");
  };

  const confirm = async () => {
    const pin = pinForWrite(writeAllowed, sendPin);
    if (pin === undefined || !status.preview_token) return;
    setBusy(true);
    setRefusal(null);
    let failure: string | null = null;
    try {
      const { written } = await copyPoliciesFromOwner(
        status.preview_token,
        pin
      );
      toast.success(
        `${written} ${written === 1 ? "policy" : "policies"} copied.`
      );
    } catch (err) {
      failure = messageOf(err);
    }
    // The dialog may close from here on: what follows only reads.
    setBusy(false);
    if (failure === null) {
      setOpen(false);
      // What was shown is over, whatever the next read says.
      setStatus(null);
    } else {
      setRefusal(copyFailure(failure, false));
    }
    if (failure === null || !wasRefused(failure)) onCopied();
    const fresh = await load();
    if (failure !== null && fresh) {
      if (
        !wasRefused(failure) &&
        fresh.follows &&
        documentsToCopy(fresh).length === 0
      ) {
        setOpen(false);
        toast.success("The policies are copied.");
      } else {
        setRefusal(copyFailure(failure, true));
      }
    }
  };

  return (
    <section
      className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border px-3 py-2.5 text-sm"
      data-testid="owner-policies"
    >
      <div className="min-w-0 flex-1">
        <p data-testid="owner-policies-summary">{summary}</p>
        {status.outside_readers && status.outside_readers.length > 0 ? (
          <p
            className="mt-1 break-words text-xs text-muted-foreground"
            data-testid="owner-policies-readers"
          >
            {status.outside_readers
              .map((r) => `${r.kind} ${r.label}`)
              .join(", ")}
          </p>
        ) : null}
      </div>
      {canCopy ? (
        <Button
          size="sm"
          variant="outline"
          onClick={() => void review()}
          disabled={busy}
          data-testid="owner-policies-copy"
        >
          {busy && !open ? (
            <Loader2 className="size-4 animate-spin" />
          ) : (
            <Copy className="size-4" />
          )}
          Copy policies
        </Button>
      ) : null}

      <Dialog
        open={open}
        // Not while a copy runs: its refusal would have nowhere to show.
        onOpenChange={(next) => !busy && setOpen(next)}
      >
        <DialogContent
          className="flex max-h-[90vh] max-w-xl flex-col overflow-hidden"
          data-testid="owner-policies-dialog"
        >
          <DialogHeader>
            <DialogTitle>Copy your current policies</DialogTitle>
            <DialogDescription>
              {pending.length === 1
                ? "This policy takes the text it has in the owner's project"
                : `These ${pending.length} policies take the text they have in the owner's project`}
              , and are kept up to date from then on. A change an agent made
              there can wait for your approval here. The text replaced here
              stays in each document&apos;s history. Everyone who can read this
              project&apos;s policies will see it.
            </DialogDescription>
          </DialogHeader>
          <ul
            className="min-h-0 flex-1 space-y-1 overflow-y-auto pr-1 text-sm"
            data-testid="owner-policies-list"
          >
            {pending.map((doc) => (
              <li
                key={doc.name}
                className="flex flex-wrap justify-between gap-x-3"
              >
                <code className="break-all">{doc.name}</code>
                <span className="text-muted-foreground">{copyEffect(doc)}</span>
              </li>
            ))}
          </ul>
          {refusal ? (
            <p
              role="alert"
              className="text-sm text-destructive"
              data-testid="owner-policies-refusal"
            >
              {refusal}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setOpen(false)}
              disabled={busy}
            >
              Cancel
            </Button>
            <Button
              onClick={() => void confirm()}
              disabled={busy || !canCopy}
              data-testid="owner-policies-confirm"
            >
              {busy ? <Loader2 className="size-4 animate-spin" /> : null}
              Copy {pending.length}{" "}
              {pending.length === 1 ? "policy" : "policies"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
