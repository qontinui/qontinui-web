"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import type { RefObject } from "react";
import { List } from "lucide-react";
import { useUIElement } from "@qontinui/ui-bridge/react";
import {
  NAVIGATION_ONLY_PROPS,
  OperatorOnly,
  Provenance,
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
import { useProbeRead } from "../_hooks/useProbeRead";
import { useTwinWords } from "../_hooks/useTwinWords";
import { probeUnread } from "../_lib/probe-read";
import { presentStatus } from "../_lib/status-presentation";
import { useTwinNavigation } from "../_lib/twin-navigation";
import type { ResolvedSubspace } from "../_lib/types";
import { SubspaceDetail } from "./SubspaceDetail";
import { SubspaceNameStatus } from "./SubspaceNameStatus";
import { TwinDialogClose } from "./TwinDialogClose";
import { SubspaceIndexNotice } from "./TwinProbeNotices";

/** What the control has open: nothing, the index, or one part's reading. */
type IndexView =
  | { kind: "closed" }
  | { kind: "index" }
  | { kind: "part"; id: string };

const CLOSED: IndexView = { kind: "closed" };

/** One part: a press closes the index and opens the part's reading. */
function IndexEntry({
  row,
  onSelect,
}: {
  row: ResolvedSubspace;
  onSelect: (id: string) => void;
}) {
  const words = useTwinWords();
  const id = `digital-twin-index-${row.id}`;
  const { ref } = useUIElement({
    id,
    label: `Digital Twin index entry: ${row.id}`,
    type: "button",
  });
  return (
    <button
      ref={ref}
      type="button"
      {...NAVIGATION_ONLY_PROPS}
      data-testid={id}
      title={presentStatus(row, words).meaning}
      onClick={() => onSelect(row.id)}
      className="flex w-full items-center justify-between gap-2 rounded px-2 py-1 text-left text-sm hover:bg-accent/50"
    >
      <SubspaceNameStatus row={row} />
    </button>
  );
}

/**
 * Leads to the query catalogue, the last thing on the Completeness tab. For
 * the operator: the catalogue's table is a list of tools, not shown while
 * presenting.
 */
function OpenCatalogueLink({ onClick }: { onClick: () => void }) {
  const { ref } = useUIElement({
    id: "digital-twin-index-open-catalogue",
    label: "Open the query catalogue (on the Completeness tab)",
    type: "button",
  });
  return (
    <Button
      ref={ref}
      data-testid="digital-twin-index-open-catalogue"
      variant="link"
      size="sm"
      className="h-auto p-0"
      onClick={onClick}
    >
      Open the query catalogue
    </Button>
  );
}

/**
 * The open index's content. It is mounted only while the index is open, so
 * the probe is read then and not on a tab that shows nothing of it.
 */
function IndexContent({
  onSelect,
  onOpenCatalogue,
}: {
  onSelect: (id: string) => void;
  /** `null` where no page offers a way to the catalogue. */
  onOpenCatalogue: (() => void) | null;
}) {
  const probe = useProbeRead();
  const { rows } = probe;
  const words = useTwinWords();
  const entries = useMemo(
    () =>
      [...rows].sort((a, b) =>
        words.parts.name(a.id).localeCompare(words.parts.name(b.id), "en")
      ),
    [rows, words]
  );
  const silence = probeUnread(probe);
  return (
    <>
      <TwinDialogClose
        id="digital-twin-close-index"
        label="Close the index of all parts"
      />
      <DialogHeader className="shrink-0">
        <DialogTitle>All parts</DialogTitle>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pr-6">
          <DialogDescription>
            {words.parts.indexCount(rows.length)}
          </DialogDescription>
          {/* Dated here: on some tabs nothing else says when it was read. */}
          <Provenance
            source={words.sources.probe}
            asOf={silence ? silence.asOf : probe.asOf}
            persistent={silence !== null || probe.asOf !== null}
          />
          <span className="text-xs text-muted-foreground">
            {words.sources.undatedStatuses}
          </span>
          {onOpenCatalogue !== null && (
            <OperatorOnly>
              <OpenCatalogueLink onClick={onOpenCatalogue} />
            </OperatorOnly>
          )}
        </div>
      </DialogHeader>
      <SubspaceIndexNotice probe={probe} />
      <div className="min-h-0 overflow-y-auto">
        <ul className="columns-1 gap-x-4 sm:columns-2 lg:columns-3 xl:columns-4">
          {entries.map((row) => (
            <li key={row.id} className="break-inside-avoid">
              <IndexEntry row={row} onSelect={onSelect} />
            </li>
          ))}
        </ul>
      </div>
    </>
  );
}

/** The reading of the part picked in the index, from the probe's current row. */
function IndexedPart({
  id,
  onClose,
  fallbackFocusRef,
}: {
  id: string;
  onClose: () => void;
  fallbackFocusRef: RefObject<HTMLElement | null>;
}) {
  const probe = useProbeRead();
  return (
    <SubspaceDetail
      row={probe.rows.find((r) => r.id === id) ?? null}
      probe={probe}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      fallbackFocusRef={fallbackFocusRef}
    />
  );
}

/**
 * "All parts": every sub-space by name with its status, one press away from
 * any tab and any scroll position, because most of the matrix lies below the
 * first screen. It lists what the matrix shows and removes nothing from it.
 *
 * One dialog at a time: a press on an entry closes the index and opens that
 * part's reading in the drawer the matrix uses. Closing either gives the
 * focus back to this control, since the pressed entry is gone by then. The
 * operator's link to the query catalogue closes the index as well, and leaves
 * the focus where it leads.
 */
export function SubspaceIndex() {
  const [view, setView] = useState<IndexView>(CLOSED);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const navigation = useTwinNavigation();
  // Set when the index closes for a part, whose drawer then has the focus, or
  // for the catalogue, whose heading then has it.
  const pickedRef = useRef(false);
  const { ref: registerTrigger } = useUIElement({
    id: "digital-twin-open-index",
    label: "All parts of the twin, by name with their status",
    type: "button",
  });
  const setTrigger = useCallback(
    (el: HTMLButtonElement | null) => {
      triggerRef.current = el;
      registerTrigger(el);
    },
    [registerTrigger]
  );

  return (
    <>
      <Dialog
        open={view.kind === "index"}
        onOpenChange={(open) => {
          pickedRef.current = false;
          setView(open ? { kind: "index" } : CLOSED);
        }}
      >
        <DialogTrigger asChild>
          <Button
            ref={setTrigger}
            {...NAVIGATION_ONLY_PROPS}
            data-testid="digital-twin-open-index"
            variant="outline"
            size="sm"
          >
            <List aria-hidden="true" className="size-4" />
            All parts
          </Button>
        </DialogTrigger>
        <DialogContent
          showCloseButton={false}
          className="flex max-h-[calc(100dvh-2rem)] flex-col gap-3 sm:max-w-[min(80rem,calc(100%-2rem))]"
          onCloseAutoFocus={(event) => {
            if (pickedRef.current) event.preventDefault();
          }}
        >
          <IndexContent
            onSelect={(id) => {
              pickedRef.current = true;
              setView({ kind: "part", id });
            }}
            onOpenCatalogue={
              navigation &&
              (() => {
                pickedRef.current = true;
                setView(CLOSED);
                navigation.openCatalogue();
              })
            }
          />
        </DialogContent>
      </Dialog>
      {view.kind === "part" && (
        <IndexedPart
          id={view.id}
          onClose={() => setView(CLOSED)}
          fallbackFocusRef={triggerRef}
        />
      )}
    </>
  );
}
