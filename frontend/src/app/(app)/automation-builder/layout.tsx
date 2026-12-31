"use client";

/**
 * Automation Builder Layout
 *
 * It wraps every automation-builder page, so that on each of them:
 * 1. the project of the address is loaded,
 * 2. every edit is saved to the server, and changes made elsewhere are heard of
 *    (`@/lib/sync`), and
 * 3. the lines at the top say what came of both.
 */

import { useEffect } from "react";
import { SyncStatusBar } from "@/components/automation-builder/sync-status/SyncStatusBar";
import { useAuth } from "@/contexts/auth-context";
import { useProjectLoader } from "@/hooks/use-project-loader";
import { syncCoordinator } from "@/lib/sync";

interface AutomationBuilderLayoutProps {
  children: React.ReactNode;
}

export default function AutomationBuilderLayout({
  children,
}: AutomationBuilderLayoutProps) {
  useProjectLoader();
  const userId = useAuth().user?.id ?? null;
  useEffect(() => {
    syncCoordinator.initialize({ userId });
  }, [userId]);

  return (
    <div className="flex h-full flex-col">
      <SyncStatusBar />
      {/* Pages size their own root to the viewport, so this box scrolls. */}
      <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
    </div>
  );
}
