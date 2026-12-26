"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useUIElement } from "@qontinui/ui-bridge/react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Boxes } from "lucide-react";
import { Caption, OperatorOnly } from "@/components/presentation";
import { CoverageMatrix } from "./_components/CoverageMatrix";
import { LifecycleView } from "./_components/LifecycleView";
import { TwinCatalog } from "./_components/TwinCatalog";
import { TwinFidelityHeader } from "./_components/TwinFidelityHeader";
import { AskTheTwin } from "./_components/AskTheTwin";
import { DeliveryVerdictCard } from "./_components/DeliveryVerdictCard";
import { OpenAskTheTwinButton } from "./_components/OpenAskTheTwinButton";
import { StatusKey } from "./_components/StatusKey";
import { SubspaceIndex } from "./_components/SubspaceIndex";
import { TwinMap } from "./_components/TwinMap";
import { UiBridgePanel } from "./_components/UiBridgePanel";
import {
  DEFAULT_TWIN_TAB,
  TwinNavigationContext,
  type TwinNavigation,
  type TwinTab,
} from "./_lib/twin-navigation";

/**
 * Digital Twin Explorer — the twin of the software-development process: the
 * environment the agents act in, the process they follow and the intent they
 * serve.
 *
 * Five tabs:
 *  - Twin map (default) — the landing view, in plain language: one card per
 *    aspect of the twin (the environment, process and intent twins, and the
 *    UI Bridge app twin) with its fidelity — observed, coverage, staleness,
 *    honesty — and the plans moving it with their live status; a card opens
 *    the aspect's parts and plans, each plan linking to its work unit (plan
 *    `2026-10-23-console-presentation-spaces` Phase 5). The engineering
 *    detail behind every number stays one tab away.
 *  - Completeness — the twin's self-fidelity (coord's fidelity
 *    report, UNKNOWN until coord serves it), then every observation
 *    sub-space (Ξ) by tier: which are live, partial, blind or unbuilt for this
 *    tenant, with the credibility envelope each live probe reports, kept
 *    visibly apart from rows that are only manifest claims; then "Ask
 *    the Twin" (your connected AI answers questions from the same tools) and
 *    coord's queryable-surface catalog.
 *  - Lifecycle — the same sub-spaces laid over the lifecycle (intent → plan →
 *    implement → verify → integrate → release → operate → learn), per stage
 *    saying how much is live-probed, how much is only claimed, and what is
 *    still planned, with the human touchpoint left at each stage.
 *  - Delivery — the parameterized "has this work unit / PR landed?" read: a
 *    work-unit slug resolves to the same `coord_query_delivery` verdict an
 *    agent gets (work-unit status ⋈ per-PR merge state ⋈ deploy state), with
 *    provenance + staleness.
 *  - UI Bridge — the runner's UI half: processed/cached spec pages + state graph
 *    vs an automation-required live snapshot.
 *
 * Beside the tabs, outside the scrolling region and so in place on every tab
 * at any scroll position, stand two controls: "All parts" lists every
 * sub-space by name with its status and opens its reading (`SubspaceIndex`);
 * for the operator it also leads to the query catalogue, the last thing on the
 * Completeness tab;
 * and "Ask the Twin" opens the Completeness tab with the focus in its question
 * box. Both reach what lies below the first screen, in one press (plan
 * `2026-12-23-digital-twin-first-screen-reachability`). While presenting,
 * "Status key" stands in the second's place and explains the status words
 * (`StatusKey`). Each tab opens at its own top.
 *
 * Renders no cloud-only extension slot, so it degrades cleanly in base deploys
 * (cells show "error" when coord / the runner is unreachable) — matching the
 * sibling coord-backed Operations / Commits pages.
 *
 * The page title is its presentation caption (`digital-twin.page`, plan
 * `2026-10-23-console-presentation-spaces` D5): the title and one-liner in
 * operator mode, plus why it matters in presentation mode. The toggle that
 * switches the lens is the layout's, in the bar above this page (`layout.tsx`).
 */
export default function DigitalTwinPage() {
  // UI Bridge: stable ids so automation can switch tabs by id.
  const { ref: tabTwinMapRef } = useUIElement({
    id: "digital-twin-tab-twin-map",
    label: "Digital Twin — Twin map tab",
    type: "button",
  });
  const { ref: tabCompletenessRef } = useUIElement({
    id: "digital-twin-tab-completeness",
    label: "Digital Twin — Completeness tab",
    type: "button",
  });
  const { ref: tabLifecycleRef } = useUIElement({
    id: "digital-twin-tab-lifecycle",
    label: "Digital Twin — Lifecycle tab",
    type: "button",
  });
  const { ref: tabDeliveryRef } = useUIElement({
    id: "digital-twin-tab-delivery",
    label: "Digital Twin — Delivery tab",
    type: "button",
  });
  const { ref: tabUiBridgeRef } = useUIElement({
    id: "digital-twin-tab-ui-bridge",
    label: "Digital Twin — UI Bridge tab",
    type: "button",
  });

  // Controlled so the sub-space drawer can switch tabs (`TwinNavigation`).
  const [tab, setTab] = useState<TwinTab>(DEFAULT_TWIN_TAB);
  // A question the drawer handed to Ask the Twin, until it has been typed in.
  const [askDraft, setAskDraft] = useState<string | null>(null);
  // The "Ask the Twin" control was pressed, until the panel has taken it up.
  const [askFocusRequested, setAskFocusRequested] = useState(false);
  // The link to the query catalogue was pressed, until the catalogue has taken
  // the focus. One-shot, so coming back to the tab later moves nothing.
  const [catalogueRequested, setCatalogueRequested] = useState(false);
  // Times the drawer opened a tab. The button pressed goes with the drawer, so
  // each time the focus goes to the tab it opened, as a press on it would.
  const [tabsOpened, setTabsOpened] = useState(0);
  const tabListRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (tabsOpened === 0) return;
    tabListRef.current
      ?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
      ?.focus({ preventScroll: true });
  }, [tabsOpened]);
  const navigation = useMemo<TwinNavigation>(
    () => ({
      askTheTwin: (question) => {
        setAskDraft(question);
        setTab("completeness");
      },
      openTab: (next) => {
        setTab(next);
        setTabsOpened((n) => n + 1);
      },
      openCatalogue: () => {
        setTab("completeness");
        setCatalogueRequested(true);
      },
    }),
    []
  );

  return (
    <div className="flex h-full flex-col overflow-hidden bg-background">
      <header className="flex shrink-0 items-center gap-2 border-b border-border px-6 py-3">
        <Boxes className="h-5 w-5 shrink-0 text-muted-foreground" />
        <Caption id="digital-twin.page" level={1} persistent />
      </header>

      <TwinNavigationContext.Provider value={navigation}>
        <Tabs
          value={tab}
          onValueChange={(value) => setTab(value as TwinTab)}
          className="flex min-h-0 flex-1 flex-col"
        >
          <div className="mx-6 mt-3 flex shrink-0 flex-wrap items-center justify-between gap-2">
            <TabsList ref={tabListRef} className="w-fit">
              <TabsTrigger ref={tabTwinMapRef} value="twin-map">
                Twin map
              </TabsTrigger>
              <TabsTrigger ref={tabCompletenessRef} value="completeness">
                Completeness
              </TabsTrigger>
              <TabsTrigger ref={tabLifecycleRef} value="lifecycle">
                Lifecycle
              </TabsTrigger>
              <TabsTrigger ref={tabDeliveryRef} value="delivery">
                Delivery
              </TabsTrigger>
              <TabsTrigger ref={tabUiBridgeRef} value="ui-bridge">
                UI Bridge
              </TabsTrigger>
            </TabsList>
            {/* Not tabs, so outside the tablist. */}
            <div className="flex items-center gap-2">
              <SubspaceIndex />
              <StatusKey />
              <OperatorOnly>
                <OpenAskTheTwinButton
                  onClick={() => {
                    setTab("completeness");
                    setAskFocusRequested(true);
                  }}
                />
              </OperatorOnly>
            </div>
          </div>

          {/* Keyed by tab: one scroll area serves all five, and would otherwise
              open each tab where the last one was scrolled to. */}
          <ScrollArea key={tab} fitWidth className="min-h-0 flex-1">
            <TabsContent value="twin-map" className="mt-0">
              <div className="px-6 py-4">
                <TwinMap />
              </div>
            </TabsContent>
            <TabsContent value="completeness" className="mt-0">
              <div className="space-y-4 px-6 py-4">
                <TwinFidelityHeader />
                <CoverageMatrix />
                <AskTheTwin
                  draft={askDraft}
                  onDraftApplied={() => setAskDraft(null)}
                  focusRequested={askFocusRequested}
                  onFocusHandled={() => setAskFocusRequested(false)}
                />
                <TwinCatalog
                  focusRequested={catalogueRequested}
                  onFocusHandled={() => setCatalogueRequested(false)}
                />
              </div>
            </TabsContent>
            <TabsContent value="lifecycle" className="mt-0">
              <div className="px-6 py-4">
                <LifecycleView />
              </div>
            </TabsContent>
            <TabsContent value="delivery" className="mt-0">
              <div className="px-6 py-4">
                <DeliveryVerdictCard />
              </div>
            </TabsContent>
            <TabsContent value="ui-bridge" className="mt-0">
              <div className="px-6 py-4">
                <UiBridgePanel />
              </div>
            </TabsContent>
          </ScrollArea>
        </Tabs>
      </TwinNavigationContext.Provider>
    </div>
  );
}
