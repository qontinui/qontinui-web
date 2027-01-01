"use client";

import { useState } from "react";
import { CircleHelp } from "lucide-react";
import { useUIElement } from "@qontinui/ui-bridge/react";
import {
  NAVIGATION_ONLY_PROPS,
  Provenance,
  usePresentationMode,
} from "@/components/presentation";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { useProbeRead } from "../_hooks/useProbeRead";
import { useTwinWords } from "../_hooks/useTwinWords";
import { statusSuffix } from "../_lib/failure-text";
import { probeUnread } from "../_lib/probe-read";
import { statusStyles, type StatusStyle } from "../_lib/status-presentation";
import type { CellStatus } from "../_lib/types";
import {
  STATUS_KEY,
  STATUS_KEY_GROUPS,
  statusCount,
  type StatusCount,
} from "../_lib/words/status-key";
import { UnknownBadge } from "./FidelityFigures";
import { TwinDialogClose } from "./TwinDialogClose";
import { UnknownReading } from "./TwinProbeNotices";

function CountText({ count }: { count: StatusCount }) {
  switch (count.kind) {
    case "count":
      return STATUS_KEY.count(count.value);
    case "reading":
      return STATUS_KEY.reading;
    case "unknown":
      return <UnknownBadge title={count.reason} />;
  }
}

function KeyEntry({
  status,
  style,
  count,
  noticed,
}: {
  status: CellStatus;
  style: StatusStyle;
  count: StatusCount;
  /** The reason the dialog's own notice already gives. */
  noticed: string | null;
}) {
  const id = `digital-twin-status-key-${status}`;
  // The notice above says why no live count is known; any other cause is here.
  const reason =
    count.kind === "unknown" && count.reason !== noticed ? count.reason : null;
  return (
    <li data-testid={id} className="py-1.5">
      <div className="flex items-center gap-2 text-sm">
        <span
          aria-hidden
          className={cn("size-2 shrink-0 rounded-full", style.dot)}
        />
        <span className="font-medium">{style.label}</span>
        <span
          data-testid={`${id}-count`}
          className="ml-auto shrink-0 text-xs text-muted-foreground tabular-nums"
        >
          <CountText count={count} />
        </span>
      </div>
      <p className="pl-4 text-xs text-muted-foreground">
        {style.meaning}
        {reason !== null && ` Count UNKNOWN: ${reason}.`}
      </p>
    </li>
  );
}

/** Mounted only while the key is open, so the probe is read only then. */
function KeyContent() {
  const probe = useProbeRead();
  const words = useTwinWords();
  const styles = statusStyles(words);
  const silence = probeUnread(probe, words);
  const unread =
    silence?.reason ?? (probe.restricted ? words.probe.restricted : null);
  return (
    <>
      <TwinDialogClose
        id="digital-twin-close-status-key"
        label="Close the status key"
      />
      <DialogHeader className="shrink-0">
        <DialogTitle>{STATUS_KEY.title}</DialogTitle>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pr-6">
          <DialogDescription>{STATUS_KEY.subtitle}</DialogDescription>
          <Provenance
            source={words.sources.probe}
            asOf={silence ? silence.asOf : probe.asOf}
            persistent={silence !== null || probe.asOf !== null}
          />
          <span className="text-xs text-muted-foreground">
            {words.sources.undatedStatuses}
          </span>
        </div>
      </DialogHeader>
      {unread !== null && (
        <UnknownReading
          reason={unread}
          consequence={STATUS_KEY.unread}
          data-testid="digital-twin-status-key-unread"
        />
      )}
      {silence === null && probe.refreshFailed && (
        <UnknownReading
          reason={words.probe.latestFailed(statusSuffix(probe.error))}
          consequence={STATUS_KEY.held}
          data-testid="digital-twin-status-key-held"
        />
      )}
      <div
        role="region"
        aria-label={STATUS_KEY.title}
        tabIndex={0}
        className="min-h-0 overflow-y-auto rounded-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      >
        <div className="gap-x-8 md:columns-2">
          {STATUS_KEY_GROUPS.map(({ heading, statuses }) => (
            <section key={heading} className="mb-3 break-inside-avoid">
              <h3 className="border-b border-border pb-1 text-xs font-semibold text-muted-foreground">
                {heading}
              </h3>
              <ul>
                {statuses.map((status) => (
                  <KeyEntry
                    key={status}
                    status={status}
                    style={styles[status]}
                    count={statusCount(status, probe, unread)}
                    noticed={unread}
                  />
                ))}
              </ul>
            </section>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">{STATUS_KEY.footer}</p>
      </div>
    </>
  );
}

function StatusKeyDialog() {
  const [open, setOpen] = useState(false);
  const { ref } = useUIElement({
    id: "digital-twin-open-status-key",
    label: "What the status words mean",
    type: "button",
  });
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          ref={ref}
          {...NAVIGATION_ONLY_PROPS}
          data-testid="digital-twin-open-status-key"
          variant="outline"
          size="sm"
        >
          <CircleHelp aria-hidden="true" className="size-4" />
          {STATUS_KEY.open}
        </Button>
      </DialogTrigger>
      <DialogContent
        showCloseButton={false}
        className="flex max-h-[calc(100dvh-2rem)] flex-col gap-3 sm:max-w-[min(72rem,calc(100%-2rem))]"
      >
        <KeyContent />
      </DialogContent>
    </Dialog>
  );
}

/**
 * "Status key": every status word on the page, what it means and how many
 * parts read it now. Offered only while presenting, on every tab: the
 * operator knows the words, and a key they do not need would repeat on every
 * visit. It only explains, so it stays live in presentation mode.
 */
export function StatusKey() {
  return usePresentationMode().presenting ? <StatusKeyDialog /> : null;
}
