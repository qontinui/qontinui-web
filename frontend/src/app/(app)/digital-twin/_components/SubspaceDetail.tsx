"use client";

import { useEffect, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Separator } from "@/components/ui/separator";
import { Loader2, Sparkles, XIcon } from "lucide-react";
import {
  LensLink,
  NAVIGATION_ONLY_PROPS,
  OperatorOnly,
  Provenance,
  WITHHELD,
  namesSecurityAdvisory,
  usePresentationMode,
} from "@/components/presentation";
import { useAgeLimit } from "../_hooks/useAgeLimit";
import { useBrowserOnline } from "../_hooks/useBrowserOnline";
import { useSubspaceRaw } from "../_hooks/useSubspaceRaw";
import { useTwinWords } from "../_hooks/useTwinWords";
import {
  drawerRawReading,
  drawerSummary,
  ownReadAnswered,
  ownReadOf,
  type DrawerLine,
} from "../_lib/drawer-reading";
import { drawerStatusAsOf, presentDrawerStatus } from "../_lib/drawer-status";
import { inLifecycleOrder, stageInfo, twinPlantInfo } from "../_lib/lifecycle";
import type { ProbeAttempt } from "../_lib/probe-read";
import { pageAccessLabel, upperFirst } from "../_lib/status-presentation";
import { askTheTwinQuestion, useTwinNavigation } from "../_lib/twin-navigation";
import { workUnitHref } from "../_lib/twin-plans";
import type { ResolvedSubspace } from "../_lib/types";
import { UnknownBadge } from "./FidelityFigures";
import {
  DrawerAskButton,
  DrawerOpenDeliveryButton,
  DrawerShowRawButton,
} from "./SubspaceDetailActions";

interface SubspaceDetailProps {
  row: ResolvedSubspace | null;
  /**
   * The probe `row` was resolved from (`useProbeRead`, without its rows):
   * whether its last refresh failed over the answer the row still shows, and
   * when that answer — or the attempt that left the row UNKNOWN — was read.
   */
  probe: ProbeAttempt;
  onOpenChange: (open: boolean) => void;
  /**
   * Where the focus goes on close when the element that had it at opening has
   * left the page: the index passes its control, its pressed entry being gone.
   */
  fallbackFocusRef?: RefObject<HTMLElement | null>;
}

function Field({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-1">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="text-right text-sm font-medium">{value}</span>
    </div>
  );
}

/** The UI test id of each line the Summary says about its read. */
const LINE_TEST_IDS: Record<DrawerLine["kind"], string> = {
  // "held": react-query holds the read — it has not been made.
  "read-unmade": "digital-twin-drawer-read-held",
  "read-in-flight": "digital-twin-drawer-read-in-flight",
  "read-error": "digital-twin-drawer-read-error",
  "read-empty": "digital-twin-drawer-read-empty",
  "read-retained": "digital-twin-drawer-read-retained",
  "probe-held": "digital-twin-drawer-probe-held",
  "no-envelope": "digital-twin-drawer-no-envelope",
};

function SummaryLine({ line }: { line: DrawerLine }) {
  if (line.kind === "read-in-flight") {
    return (
      <p
        data-testid={LINE_TEST_IDS[line.kind]}
        className="flex items-center gap-2 text-sm text-muted-foreground"
      >
        <Loader2 className="size-3.5 animate-spin" />
        <span>{line.text}</span>
      </p>
    );
  }
  return (
    <p
      data-testid={LINE_TEST_IDS[line.kind]}
      className="text-sm text-muted-foreground"
    >
      {line.text}
    </p>
  );
}

/**
 * Detail drawer for one sub-space. It can show two readings of one observer,
 * and says which is which in every state of the reads behind them:
 *
 * - **Status** is the page probe's answer for the row — the cell's status,
 *   worded with the probe as its source and dated by when the probe read it
 *   (`drawer-status.ts`). A last answer kept after a failed refresh is named
 *   as one ("Last answer: Live", on the ignorance floor's dot); an UNKNOWN
 *   row says there is no current reading, unless this drawer's own LATEST
 *   read answered, when it points at the Summary instead — as an error or a
 *   refusal does beside that reading.
 * - **Summary** is a reading of the observer (`drawer-reading.ts`): for a
 *   row on coord's twin door, this drawer's own raw read of it — the exact
 *   JSON an AI agent receives, summarized; for the admin outbound budget, an
 *   `envelope` door off the twin door, the probe's answer for the row, once
 *   there is one. Each reading is dated by when it was read, and its
 *   staleness is its staleness then — for the envelope door, its worst
 *   bucket's, named so, or UNKNOWN when no age was served (never "live").
 *   One kept after a failed read leads with
 *   that failure, is introduced as the last one read, and its envelope is
 *   never headed "Live". With no reading the Summary says why (not made, in
 *   flight, failed), and an envelope door with no probe answer has none.
 *
 * For all rows it shows the twin and lifecycle stages, the backing coord tool
 * / observer module, the research doc and, while the row is still being
 * built, the plan building it — a link to that plan's work unit (plain text
 * while presenting, until that page can be presented: `LensLink`; and no name
 * at all when it is about a security advisory, as in the page's plan list).
 *
 * In presentation mode (plan `2026-10-23-console-presentation-spaces` D3.2)
 * the drawer keeps only navigation: "Ask the Twin about this" leads to a
 * control that starts an AI session, and the raw JSON is engineering detail
 * an outsider is not shown, so both are `OperatorOnly`; closing the drawer
 * and opening the Delivery tab only change what is displayed.
 */
export function SubspaceDetail({
  row,
  probe,
  onOpenChange,
  fallbackFocusRef,
}: SubspaceDetailProps) {
  const { presenting } = usePresentationMode();
  const words = useTwinWords();
  const readsRaw = !!row && row.liveProbed && row.doorShape !== "envelope";
  const rawQuery = useSubspaceRaw(row?.id ?? null, readsRaw);
  const ageLimit = useAgeLimit();
  // Why that read may be unmade: react-query makes none while this browser
  // is offline.
  const online = useBrowserOnline();
  const [showRaw, setShowRaw] = useState(false);

  // Collapse the raw view whenever a different sub-space is opened.
  useEffect(() => {
    setShowRaw(false);
  }, [row?.id]);

  // UI Bridge: each button registers its own stable id where it renders
  // (`SubspaceDetailActions.tsx`), so the drawer holds no registration for a
  // button it is not showing.
  const navigation = useTwinNavigation();
  // The drawer has no DialogTrigger for Radix to give the focus back to, so
  // it remembers what had the focus when it opened and returns it itself.
  const openerRef = useRef<Element | null>(null);
  // Closed by a button that leads elsewhere: the page moves the focus there
  // (`TwinNavigation`).
  const leftRef = useRef(false);
  const rememberOpener = () => {
    openerRef.current = document.activeElement;
    leftRef.current = false;
  };
  const returnFocus = (event: Event) => {
    event.preventDefault();
    const taken =
      document.activeElement !== null &&
      document.activeElement !== document.body;
    if (leftRef.current || taken) return;
    const opener = openerRef.current;
    const target =
      opener instanceof HTMLElement &&
      opener !== document.body &&
      opener.isConnected
        ? opener
        : fallbackFocusRef?.current;
    // It was in view when it was pressed, so the page stays where it is.
    target?.focus({ preventScroll: true });
  };
  // Close the drawer, then go.
  const navigate = (go: (nav: NonNullable<typeof navigation>) => void) => {
    if (!navigation) return;
    leftRef.current = true;
    onOpenChange(false);
    go(navigation);
  };

  if (!row) return null;
  // The drawer's own read, by what its LATEST attempt did — a failed refetch
  // keeps react-query's data, and that is a retained reading, not an answer.
  const own = ownReadOf(readsRaw, rawQuery, online, row.doorShape);
  const style = presentDrawerStatus(
    row,
    { probe, ownReadAnswered: ownReadAnswered(own) },
    words
  );
  const summary = drawerSummary({
    row,
    probe,
    own,
    presenting,
    ageLimit,
    words,
  });
  const reading = summary?.reading ?? null;
  // An envelope door's Summary IS the probe's answer, already dated by the
  // probe: a second, identical chip under the Status would add nothing.
  const statusAsOf =
    reading?.source === words.sources.probe
      ? undefined
      : drawerStatusAsOf(row, probe);
  const rawReading = drawerRawReading(own);

  return (
    <Dialog open={!!row} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-w-lg"
        showCloseButton={false}
        onOpenAutoFocus={rememberOpener}
        onCloseAutoFocus={returnFocus}
      >
        {/* The shared close button, marked navigation-only: closing the
            drawer changes only what is displayed. */}
        <DialogClose
          {...NAVIGATION_ONLY_PROPS}
          className="ring-offset-background focus:ring-ring absolute top-4 right-4 rounded-xs opacity-70 transition-opacity hover:opacity-100 focus:ring-2 focus:ring-offset-2 focus:outline-hidden [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"
        >
          <XIcon />
          <span className="sr-only">Close</span>
        </DialogClose>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <span
              data-testid="digital-twin-drawer-status-dot"
              className={`size-2.5 rounded-full ${style.dot}`}
            />
            <span className={words.parts.nameClassName}>
              {words.parts.name(row.id)}
            </span>
            <OperatorOnly>
              <span className="font-mono text-sm text-muted-foreground">
                {row.symbol}
              </span>
            </OperatorOnly>
          </DialogTitle>
          <DialogDescription>
            {words.parts.sentence(row.id, row.description)}
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-[70vh] overflow-y-auto pr-1 text-sm">
          {/* A reading of the observer, or why there is none: the drawer's
              own read for a twin-door row, the probe's answer for an
              envelope door once it has one. */}
          {summary && (
            <div
              data-testid="digital-twin-drawer-summary"
              className="mb-3 rounded-md border border-border bg-muted/40 p-3"
            >
              <div className="mb-1 flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
                <Sparkles className="size-3.5" /> Summary
              </div>
              {summary.lines.map((line) => (
                <SummaryLine key={line.kind} line={line} />
              ))}
              {reading && (
                <>
                  <p
                    data-testid="digital-twin-drawer-reading"
                    className="text-sm"
                  >
                    {reading.prose}
                  </p>
                  {/* When it was read, in both modes: nothing else in the
                      drawer dates it, and a kept reading must say it is old. */}
                  <Provenance
                    persistent
                    source={reading.source}
                    asOf={reading.asOf}
                    className="mt-2"
                    data-testid="digital-twin-drawer-reading-provenance"
                  />
                </>
              )}
            </div>
          )}

          <Field label="Status" value={style.label} />
          <p
            data-testid="digital-twin-drawer-status-meaning"
            className="pb-2 text-xs text-muted-foreground"
          >
            {style.meaning}
          </p>
          {/* When the probe read what the Status says — an UNKNOWN by the
              attempt that left it so; nothing for a manifest claim or a
              probe in flight. */}
          {statusAsOf !== undefined && (
            <Provenance
              persistent
              source={words.sources.probe}
              asOf={statusAsOf}
              className="mb-2"
              data-testid="digital-twin-drawer-status-provenance"
            />
          )}
          <Field label="Twin" value={twinPlantInfo(row.twin).label} />
          <Field
            label="Lifecycle stages"
            value={inLifecycleOrder(row.stages)
              .map((stage) => stageInfo(stage).label)
              .join(", ")}
          />
          <OperatorOnly>
            <Field label="Tier" value={`Tier ${row.tier}`} />
            <Field label="Layer" value={row.layer} />
            <Field label="Research status" value={row.research_status} />
          </OperatorOnly>
          {/* What the row's query_kind + ask_via mean HERE — the raw
              query_kind reads `parameterized` even for a tool coord's own
              catalog lists as kind `snapshot`. */}
          <Field label="On this page" value={pageAccessLabel(row, words)} />
          {/* Act on that answer: the drawer closes and the page goes there.
              Only where the row really is askable — `not-on-this-page` and
              claim-only rows get no button. A `system-tenant` row keeps its
              Ask button: coord answers it on a runner registered to
              Qontinui's own tenant, Ask the Twin uses the user's connected
              runner, and the page does not see that runner's tenant (it is
              not the workspace the page shows, so a `restricted` probe does
              not tell it either). "On this page" above names the runners
              that can, live-probed or not. */}
          {navigation &&
            row.query_kind === "parameterized" &&
            (row.ask_via === "ask-the-twin" ||
              row.ask_via === "delivery-tab") && (
              <div className="flex justify-end pb-1">
                {row.ask_via === "ask-the-twin" && (
                  <OperatorOnly>
                    <DrawerAskButton
                      onClick={() =>
                        navigate((nav) =>
                          nav.askTheTwin(askTheTwinQuestion(row))
                        )
                      }
                    />
                  </OperatorOnly>
                )}
                {row.ask_via === "delivery-tab" && (
                  <DrawerOpenDeliveryButton
                    onClick={() => navigate((nav) => nav.openTab("delivery"))}
                  />
                )}
              </div>
            )}

          {reading?.envelope && (
            <>
              <Separator className="my-2" />
              <p
                data-testid="digital-twin-drawer-envelope-heading"
                className="pb-1 text-xs font-semibold text-muted-foreground"
              >
                {reading.envelope.heading}
              </p>
              {reading.envelope.facts.map((f) => (
                <Field
                  key={f.label}
                  label={f.label}
                  value={
                    f.unknownReason !== undefined ? (
                      <UnknownBadge title={`${upperFirst(f.unknownReason)}.`} />
                    ) : (
                      f.value
                    )
                  }
                />
              ))}
            </>
          )}

          {/* The token the probe's failed read carried for the row. The
              Status says it in words; the token is the operator's. */}
          {row.error && (
            <OperatorOnly>
              <Separator className="my-2" />
              <Field label="Probe error" value={row.error} />
            </OperatorOnly>
          )}

          {/* The codes behind the row: the operator's alone. */}
          <OperatorOnly>
            <Separator className="my-2" />
            <Field
              label="coord tool"
              value={
                row.coord_query_tool ? (
                  <code className="text-xs">{row.coord_query_tool}</code>
                ) : (
                  "—"
                )
              }
            />
            <Field
              label="Observer"
              value={
                row.observer_module ? (
                  <code className="text-xs">{row.observer_module}</code>
                ) : (
                  "—"
                )
              }
            />
            <Field
              label="Research"
              value={<code className="text-xs">{row.research_doc}</code>}
            />
          </OperatorOnly>
          {row.plan && presenting && <Separator className="my-2" />}
          {row.plan && (
            <Field
              label={words.drawer.plannedIn}
              value={
                presenting && namesSecurityAdvisory(row.plan) ? (
                  <span
                    data-testid="digital-twin-drawer-plan-withheld"
                    data-redacted="true"
                  >
                    name {WITHHELD}
                  </span>
                ) : (
                  <LensLink
                    href={workUnitHref(row.plan)}
                    data-testid="digital-twin-drawer-plan-link"
                    className="font-mono text-xs text-primary underline-offset-4 hover:underline"
                    textClassName="font-mono text-xs"
                  >
                    {row.plan}
                  </LensLink>
                )
              }
            />
          )}

          {/* Raw data view — the exact JSON an AI agent receives. */}
          {rawReading && (
            <OperatorOnly>
              <Separator className="my-2" />
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-muted-foreground">
                  {rawReading.kind === "report" ? "Raw report" : "Raw verdict"}
                </span>
                <DrawerShowRawButton
                  showRaw={showRaw}
                  onToggle={() => setShowRaw((v) => !v)}
                />
              </div>
              <p
                data-testid="digital-twin-drawer-raw-caption"
                className="pb-2 text-[11px] text-muted-foreground"
              >
                {rawReading.retained
                  ? "The exact JSON an AI agent received from "
                  : "The exact JSON an AI agent receives from "}
                <code>{rawReading.tool ?? row.coord_query_tool}</code>
                {rawReading.retained ? ", at this drawer's last read." : "."}
              </p>
              {showRaw && (
                <pre className="max-h-72 overflow-auto rounded-md border border-border bg-muted/50 p-3 text-[11px] leading-relaxed">
                  {JSON.stringify(rawReading.json, null, 2)}
                </pre>
              )}
            </OperatorOnly>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
