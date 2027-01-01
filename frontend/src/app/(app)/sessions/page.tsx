"use client";

/**
 * /sessions — the list of agent sessions, for the operator.
 *
 * The list is `SessionsConsole`; this page adds the header, the computer names
 * and what a link set (`?device=`, `?status=`). `sessions.page` is the id
 * Spec-CI asserts on. `/admin/agent-sessions` and `/environments/sessions` 308
 * here. Plans `2026-08-26-sessions-console-consolidation` and
 * `2027-01-01-ux-operator-pages-batch-1` Phase 9.
 */

import { useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useAuth } from "@/contexts/auth-context";
import { useTenant } from "@/contexts/tenant-context";
import { NAVIGATION_ONLY_PROPS } from "@/components/console/navigationOnly";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  SessionsConsole,
  parseStatusTab,
} from "@/components/sessions/SessionsConsole";
import { TenantSwitcher } from "@/components/sessions/TenantSwitcher";
import { SavedSessionListsPanel } from "@/components/sessions/SavedSessionListsPanel";
import { useDeviceStatusStream } from "@/components/operations/useDeviceStatusStream";

export default function SessionsPage() {
  const { user } = useAuth();
  const tenant = useTenant();
  const deviceStatus = useDeviceStatusStream();
  const searchParams = useSearchParams();
  // `?device=` — `environments/machines/page.tsx` already builds exactly this
  // deep link against `/environments/sessions`, and Phase 3's 308 preserves it
  // verbatim onto this route.
  const device = searchParams.get("device") ?? undefined;
  // `?status=` — `/admin/agent-sessions?live=true` 308s to `?status=live`.
  // An unrecognized value is dropped rather than widened to "all", so a
  // typo'd deep link does not silently render as a working one.
  const status = parseStatusTab(searchParams.get("status")) ?? undefined;

  // Build a device_id → hostname resolver from the live device-status stream.
  // Sessions store device_id (UUID); operators recognize hostnames.
  const hostnameFor = useMemo(() => {
    const byId = new Map<string, string>();
    for (const row of deviceStatus.byHostname.values()) {
      if (row.hostname) byId.set(row.device_id, row.hostname);
    }
    return (deviceId: string) => byId.get(deviceId);
  }, [deviceStatus.byHostname]);

  const [savedListsOpen, setSavedListsOpen] = useState(false);

  if (!user) return null;

  return (
    <div
      className="h-[calc(100vh-44px)] flex flex-col bg-background overflow-hidden"
      data-ui-bridge-id="sessions.page"
    >
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 sm:px-6 py-2 border-b border-border shrink-0">
        <h1 className="mr-auto text-lg font-semibold">Sessions</h1>
        {/*
         * Tenant switcher only renders when the operator belongs to
         * >1 tenant (plan §D12). Single-tenant operators see nothing
         * — the choice is structurally hidden.
         */}
        <div className="order-last flex flex-wrap items-center gap-2 sm:order-none">
          {tenant.error && (
            <span
              className="text-xs text-red-300"
              data-ui-bridge-id="sessions.tenant-error"
              title={tenant.error}
            >
              workspace not loaded
            </span>
          )}
          <TenantSwitcher />
        </div>
        <Button
          {...NAVIGATION_ONLY_PROPS}
          type="button"
          size="sm"
          variant="outline"
          aria-expanded={savedListsOpen}
          onClick={() => setSavedListsOpen((open) => !open)}
          title="Which sessions were open in which tab of a runner, saved for 14 days"
          data-testid="sessions-saved-lists-toggle"
        >
          Saved tab lists
        </Button>
      </header>

      <ScrollArea className="flex-1 min-h-0" fitWidth>
        <div className="px-4 sm:px-6 py-3 space-y-4">
          {savedListsOpen && (
            <SavedSessionListsPanel hostnameFor={hostnameFor} defaultOpen />
          )}
          <SessionsConsole
            hostnameFor={hostnameFor}
            initialDevice={device}
            initialStatus={status}
          />
        </div>
      </ScrollArea>
    </div>
  );
}
