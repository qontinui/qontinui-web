"use client";

/**
 * Automation Builder Layout
 *
 * It wraps every automation-builder page, so that on each of them:
 * 1. the project of the address is loaded,
 * 2. every edit is saved to the server (`@/lib/sync`), and
 * 3. the line at the top says whether that worked.
 */

import { useEffect } from "react";
import { SyncStatusBar } from "@/components/automation-builder/sync-status/SyncStatusBar";
import { useProjectLoader } from "@/hooks/use-project-loader";
import { syncCoordinator } from "@/lib/sync";

interface AutomationBuilderLayoutProps {
  children: React.ReactNode;
}

export default function AutomationBuilderLayout({
  children,
}: AutomationBuilderLayoutProps) {
  useProjectLoader();
  useEffect(() => {
    // Without a token the lock notifications stay off.
    syncCoordinator.initialize({ authToken: null });
  }, []);

  return (
    <div className="flex h-full flex-col">
      <SyncStatusBar />
      {/* Pages size their own root to the viewport, so this box scrolls. */}
      <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
    </div>
  );
}
