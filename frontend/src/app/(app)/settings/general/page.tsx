"use client";

import { useState } from "react";
import {
  useRunnerHealth,
  type GeneralSettings,
  type RunnerApi,
} from "@/lib/runner-api";
import { RunnerOfflineState } from "@/components/runner/RunnerOfflineState";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";
import {
  Loader2,
  Save,
  Settings,
  FileText,
  Wrench,
  Info,
  Sparkles,
} from "lucide-react";
import { useAdvancedAutomation } from "@/contexts/advanced-automation-context";
import { SettingsLoadAlert } from "../_components/SettingsLoadAlert";
import { useRunnerDocument } from "../_hooks/useRunnerDocument";

const loadGeneralSettings = (api: RunnerApi) => api.getGeneralSettings();

/**
 * Client-only "Show advanced automation features" toggle.
 *
 * Persisted in localStorage via {@link useAdvancedAutomation} (key
 * `showAdvancedAutomation`). Rendered outside the runner-online gate because
 * it's a pure UI preference that drives the shared navigation package's
 * `setShowHiddenItems`, independent of any runner connection.
 */
function AdvancedAutomationSection() {
  const { showAdvancedAutomation, setShowAdvancedAutomation } =
    useAdvancedAutomation();

  return (
    <div className="rounded-lg border border-border">
      <div className="px-4 py-3 border-b border-border bg-muted/50">
        <h3 className="text-sm font-medium flex items-center gap-2">
          <Sparkles className="size-4" />
          Advanced Features
        </h3>
        <p className="text-xs text-muted-foreground">
          Optional surfaces hidden from the sidebar by default
        </p>
      </div>
      <div className="p-4 space-y-4">
        <div className="flex items-center justify-between">
          <div className="space-y-0.5">
            <Label
              htmlFor="show-advanced-automation"
              className="text-sm text-foreground"
            >
              Show advanced automation features
            </Label>
            <p className="text-xs text-muted-foreground">
              Reveals the workflow-authoring tools (Workflow Builder, Step
              Builders) in the sidebar. The Terminal/session flow is the primary
              way to run AI work; these are advanced surfaces for building
              reusable, gated, scheduled workflows.
            </p>
          </div>
          <Switch
            id="show-advanced-automation"
            checked={showAdvancedAutomation}
            onCheckedChange={setShowAdvancedAutomation}
          />
        </div>
      </div>
    </div>
  );
}

export default function GeneralSettingsPage() {
  const { isOffline, isLoading: healthLoading } = useRunnerHealth();
  const {
    runnerApi,
    document: settings,
    error: loadError,
    loading,
    edit,
    reload,
  } = useRunnerDocument<GeneralSettings>(
    loadGeneralSettings,
    isOffline,
    "Failed to load general settings"
  );
  const loaded = settings !== null;
  const [saving, setSaving] = useState(false);

  const handleSave = async () => {
    if (!settings) return;
    setSaving(true);
    try {
      await runnerApi.saveGeneralSettings(settings);
      toast.success("Settings saved");
    } catch (err) {
      toast.error(
        `Failed to save: ${err instanceof Error ? err.message : "Unknown error"}`
      );
    } finally {
      setSaving(false);
    }
  };

  if (healthLoading || loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="size-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (isOffline) {
    // The advanced-features toggle is a client-only UI preference and must
    // remain available even when the runner is offline.
    return (
      <div className="p-6 space-y-6">
        <AdvancedAutomationSection />
        <RunnerOfflineState />
      </div>
    );
  }

  return (
    <div className="p-6 space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold flex items-center gap-2">
            <Settings className="size-5" />
            General
          </h2>
          <p className="text-sm text-muted-foreground mt-1">
            Application preferences and default behaviors
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-3">
          {!loaded && <SettingsLoadAlert error={loadError} onRetry={reload} />}
          <Button
            onClick={handleSave}
            disabled={saving || !loaded}
            variant="brand-primary"
            size="sm"
          >
            {saving ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <Save className="size-4" />
            )}
            Save
          </Button>
        </div>
      </div>

      {/* Advanced Features Section (client-only UI preference) */}
      <AdvancedAutomationSection />

      {/* Application Section */}
      <div className="rounded-lg border border-border">
        <div className="px-4 py-3 border-b border-border bg-muted/50">
          <h3 className="text-sm font-medium flex items-center gap-2">
            <Wrench className="size-4" />
            Application
          </h3>
          <p className="text-xs text-muted-foreground">
            Startup and loading behavior
          </p>
        </div>
        <div className="p-4 space-y-4">
          <div className="flex items-center justify-between">
            <div className="space-y-0.5">
              <Label htmlFor="auto-load" className="text-sm text-foreground">
                Auto-load Last Configuration
              </Label>
              <p className="text-xs text-muted-foreground">
                Automatically load the last used configuration when the runner
                starts
              </p>
            </div>
            <Switch
              id="auto-load"
              checked={settings?.auto_load_last_config ?? false}
              onCheckedChange={(checked) =>
                edit((doc) => ({ ...doc, auto_load_last_config: checked }))
              }
              disabled={!loaded}
            />
          </div>

          <div className="flex items-start gap-2 p-3 rounded-md bg-blue-500/5 border border-blue-500/10">
            <Info className="size-4 text-blue-400 mt-0.5 shrink-0" />
            <p className="text-xs text-muted-foreground">
              When enabled, the runner will restore your previous GUI automation
              configuration on startup, saving you from manually loading it each
              time.
            </p>
          </div>
        </div>
      </div>

      {/* Workflow Builder Section */}
      <div className="rounded-lg border border-border">
        <div className="px-4 py-3 border-b border-border bg-muted/50">
          <h3 className="text-sm font-medium flex items-center gap-2">
            <FileText className="size-4" />
            Workflow Builder
          </h3>
          <p className="text-xs text-muted-foreground">
            Default settings for new workflows
          </p>
        </div>
        <div className="p-4 space-y-4">
          <div className="flex items-center justify-between">
            <div className="space-y-0.5">
              <Label
                htmlFor="include-summary"
                className="text-sm text-foreground"
              >
                Include AI Summary in New Workflows
              </Label>
              <p className="text-xs text-muted-foreground">
                Add a summary generation step to new workflows by default
              </p>
            </div>
            <Switch
              id="include-summary"
              checked={settings?.include_summary_step_by_default ?? true}
              onCheckedChange={(checked) =>
                edit((doc) => ({
                  ...doc,
                  include_summary_step_by_default: checked,
                }))
              }
              disabled={!loaded}
            />
          </div>

          <div className="flex items-start gap-2 p-3 rounded-md bg-blue-500/5 border border-blue-500/10">
            <Info className="size-4 text-blue-400 mt-0.5 shrink-0" />
            <p className="text-xs text-muted-foreground">
              AI summaries provide a concise overview of each workflow run,
              including key findings and outcomes. You can always toggle this
              per workflow.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
