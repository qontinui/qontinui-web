"use client";

import { useCallback, useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { usePageSpecs } from "@/hooks/usePageSpecs";
import { useDiscoveredSpec } from "@/lib/ui-bridge/use-discovered-specs";
import type { SpecConfig } from "@qontinui/ui-bridge/specs";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Monitor, History, KeyRound } from "lucide-react";
import { RegisteredDevicesList } from "@/components/runners/RegisteredDevicesList";
import { ConnectionHistoryTable } from "@/components/runners/ConnectionHistoryTable";
import { PairCodeMintCard } from "@/components/server-runners/PairCodeMintCard";
import { runnerKeys } from "@/hooks/useRunners";
import { useRealtimeConnections } from "@/hooks/useRealtimeConnections";

/**
 * Re-read the device list when the realtime channel reports a reachable runner coming,
 * going or renamed, rather than at the next poll. The push is only the trigger: the page
 * still renders one snapshot.
 */
function useRefetchDevicesOnPush() {
  const queryClient = useQueryClient();
  const { runners, loaded } = useRealtimeConnections();
  const reachable = loaded
    ? runners
        .map((r) => `${r.id}:${r.derivedStatus}:${r.name}`)
        .sort()
        .join()
    : null;
  const seen = useRef(reachable);
  useEffect(() => {
    if (seen.current !== null && seen.current !== reachable) {
      void queryClient.invalidateQueries({ queryKey: runnerKeys.registered() });
    }
    seen.current = reachable;
  }, [queryClient, reachable]);
}

const TABS = ["devices", "history", "pair"] as const;
type RunnersTab = (typeof TABS)[number];

/** The tab a `?tab=` value names. Devices is the default and needs no value. */
function tabOf(value: string | null | undefined): RunnersTab {
  return TABS.find((tab) => tab === value) ?? "devices";
}

const TRIGGER_CLASS = "h-8 flex-none gap-2";

export default function RunnersPage() {
  const discoveredSpec = useDiscoveredSpec("runners");
  usePageSpecs(
    discoveredSpec ? { runners: discoveredSpec.config as SpecConfig } : {}
  );
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const tab = tabOf(searchParams?.get("tab"));
  const setTab = useCallback(
    (next: string) => {
      const params = new URLSearchParams(searchParams?.toString() ?? "");
      if (next === "devices") params.delete("tab");
      else params.set("tab", next);
      const query = params.toString();
      router.replace(query ? `${pathname}?${query}` : (pathname ?? ""), {
        scroll: false,
      });
    },
    [router, pathname, searchParams]
  );
  useRefetchDevicesOnPush();

  return (
    <div className="mx-auto max-w-7xl space-y-4 p-3 text-foreground sm:p-6">
      <h1 className="text-[22px] font-semibold">Manage Runners</h1>

      <Tabs value={tab} onValueChange={setTab} className="space-y-4">
        <TabsList className="h-auto max-w-full flex-wrap justify-start">
          <TabsTrigger value="devices" className={TRIGGER_CLASS}>
            <Monitor className="h-4 w-4" />
            Devices
          </TabsTrigger>
          <TabsTrigger value="history" className={TRIGGER_CLASS}>
            <History className="h-4 w-4" />
            Session History
          </TabsTrigger>
          <TabsTrigger value="pair" className={TRIGGER_CLASS}>
            <KeyRound className="h-4 w-4" />
            Pair a runner
          </TabsTrigger>
        </TabsList>

        <TabsContent value="devices">
          <RegisteredDevicesList />
        </TabsContent>
        <TabsContent value="history">
          <ConnectionHistoryTable />
        </TabsContent>
        <TabsContent value="pair">
          <PairCodeMintCard />
        </TabsContent>
      </Tabs>
    </div>
  );
}
