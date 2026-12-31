"use client";

export const dynamic = "force-dynamic";

import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@/contexts/auth-context";
import { analyticsService } from "@/services/service-factory";
import type { UsageSummary } from "@/services/analytics-service";
import { FolderOpen, HardDrive } from "lucide-react";

import { MetricCard } from "@/components/common/_components/MetricCard";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

export default function AnalyticsPage() {
  const { user } = useAuth();
  const [loading, setLoading] = useState(true);
  const [usageSummary, setUsageSummary] = useState<UsageSummary | null>(null);

  const loadAnalytics = useCallback(async () => {
    setLoading(true);
    try {
      setUsageSummary(await analyticsService.getUsageSummary());
    } catch (error) {
      console.error("Failed to load analytics:", error);
      setUsageSummary(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (user) {
      loadAnalytics();
    }
  }, [user, loadAnalytics]);

  const formatBytes = (bytes: number) => {
    if (bytes === 0) return "0 Bytes";
    const k = 1024;
    const sizes = ["Bytes", "KB", "MB", "GB", "TB"];
    const i = Math.min(
      Math.floor(Math.log(bytes) / Math.log(k)),
      sizes.length - 1
    );
    return Math.round((bytes / Math.pow(k, i)) * 100) / 100 + " " + sizes[i];
  };

  if (!user) {
    return null;
  }

  return (
    <div className="h-[calc(100vh-44px)] flex flex-col bg-background overflow-hidden">
      <header className="flex items-center justify-between px-6 py-3 border-b border-border shrink-0">
        <h1 className="text-lg font-semibold">Analytics</h1>
        <div className="text-right">
          <p className="text-sm font-medium">
            {user.full_name || user.username}
          </p>
          <p className="text-xs text-muted-foreground">{user.email}</p>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto">
        {loading ? (
          <div className="text-center py-12 text-muted-foreground">
            Loading analytics...
          </div>
        ) : usageSummary ? (
          <div className="p-6">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-px bg-border rounded-lg overflow-hidden">
              <div
                className="bg-background px-4 py-3"
                data-ui-bridge-id="analytics.total-projects"
              >
                <MetricCard
                  title="Total Projects"
                  value={usageSummary.projects_count}
                  icon={FolderOpen}
                  color="var(--color-brand-secondary)"
                />
              </div>
              <div
                className="bg-background px-4 py-3"
                data-ui-bridge-id="analytics.storage-used"
              >
                <MetricCard
                  title="Storage Used"
                  value={formatBytes(usageSummary.storage_used)}
                  icon={HardDrive}
                  color="var(--color-brand-success)"
                />
              </div>
            </div>
          </div>
        ) : (
          <div className="p-6">
            <Alert variant="destructive">
              <AlertDescription className="flex items-center justify-between gap-4">
                Your analytics could not be loaded.
                <Button variant="outline" size="sm" onClick={loadAnalytics}>
                  Try again
                </Button>
              </AlertDescription>
            </Alert>
          </div>
        )}
      </div>
    </div>
  );
}
