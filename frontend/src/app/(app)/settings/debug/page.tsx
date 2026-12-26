"use client";

import { useState } from "react";
import {
  useRunnerHealth,
  type DebugSettings,
  type DeviceInfo,
  type RunnerApi,
} from "@/lib/runner-api";
import { RunnerOfflineState } from "@/components/runner/RunnerOfflineState";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";
import {
  Loader2,
  Save,
  FlaskConical,
  Monitor,
  Copy,
  Check,
  Info,
} from "lucide-react";
import { SettingsLoadAlert } from "../_components/SettingsLoadAlert";
import { useRunnerDocument } from "../_hooks/useRunnerDocument";

const loadDebugSettings = (api: RunnerApi) => api.getDebugSettings();
const loadDeviceInfo = (api: RunnerApi) => api.getDeviceInfo();

export default function DebugSettingsPage() {
  const { isOffline, isLoading: healthLoading } = useRunnerHealth();
  const {
    runnerApi,
    document: settings,
    error: loadError,
    loading,
    edit,
    reload: reloadSettings,
  } = useRunnerDocument<DebugSettings>(
    loadDebugSettings,
    isOffline,
    "Failed to load debug settings"
  );
  const loaded = settings !== null;
  // Read on its own: Save needs the settings only.
  const {
    document: deviceInfo,
    loading: deviceLoading,
    reload: reloadDevice,
  } = useRunnerDocument<DeviceInfo>(loadDeviceInfo, isOffline);
  const [saving, setSaving] = useState(false);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  const topMatchesCount = settings?.top_matches_count ?? 5;
  const setTopMatchesCount = (count: number) =>
    edit((doc) => ({ ...doc, top_matches_count: count }));

  const retryLoad = () => {
    void reloadSettings();
    void reloadDevice();
  };

  const handleSave = async () => {
    if (!settings) return;
    setSaving(true);
    try {
      await runnerApi.saveDebugSettings(settings);
      toast.success("Settings saved");
    } catch (err) {
      toast.error(
        `Failed to save: ${err instanceof Error ? err.message : "Unknown error"}`
      );
    } finally {
      setSaving(false);
    }
  };

  const copyToClipboard = async (value: string, field: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(field);
      setTimeout(() => setCopiedField(null), 2000);
    } catch {
      toast.error("Failed to copy to clipboard");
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
    return <RunnerOfflineState />;
  }

  return (
    <div className="p-6 space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold flex items-center gap-2">
            <FlaskConical className="size-5" />
            Debug
          </h2>
          <p className="text-sm text-muted-foreground mt-1">
            Diagnostics, debug modes, and device information
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-3">
          {!loaded && (
            <SettingsLoadAlert error={loadError} onRetry={retryLoad} />
          )}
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

      {/* Debug Settings */}
      <div className="rounded-lg border border-border">
        <div className="px-4 py-3 border-b border-border bg-muted/50">
          <h3 className="text-sm font-medium flex items-center gap-2">
            <FlaskConical className="size-4" />
            Debug
          </h3>
          <p className="text-xs text-muted-foreground">
            Image matching diagnostics and debug output
          </p>
        </div>
        <div className="p-4 space-y-4">
          <div className="flex items-center justify-between">
            <div className="space-y-0.5">
              <Label htmlFor="image-debug" className="text-sm text-foreground">
                Enable Image Match Debug Mode
              </Label>
              <p className="text-xs text-muted-foreground">
                Save annotated screenshots showing match regions and confidence
                scores
              </p>
            </div>
            <Switch
              id="image-debug"
              checked={settings?.enable_image_debug ?? false}
              onCheckedChange={(checked) =>
                edit((doc) => ({ ...doc, enable_image_debug: checked }))
              }
              disabled={!loaded}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="top-matches" className="text-sm text-foreground">
              Top Matches to Display
            </Label>
            <p className="text-xs text-muted-foreground">
              Number of top match candidates to show in debug output (1-10)
            </p>
            <Input
              id="top-matches"
              type="number"
              min={1}
              max={10}
              value={topMatchesCount}
              onChange={(e) => {
                const val = parseInt(e.target.value);
                if (!isNaN(val) && val >= 1 && val <= 10) {
                  setTopMatchesCount(val);
                }
              }}
              disabled={!loaded}
              className="w-24 bg-background border-border"
            />
            <input
              type="range"
              min={1}
              max={10}
              value={topMatchesCount}
              onChange={(e) => setTopMatchesCount(parseInt(e.target.value))}
              disabled={!loaded}
              className="w-full h-2 bg-background rounded-lg appearance-none cursor-pointer accent-primary disabled:cursor-not-allowed disabled:opacity-50"
            />
          </div>

          <div className="flex items-start gap-2 p-3 rounded-md bg-blue-500/5 border border-blue-500/10">
            <Info className="size-4 text-blue-400 mt-0.5 shrink-0" />
            <p className="text-xs text-muted-foreground">
              When image debug mode is enabled, the runner saves annotated
              screenshots to{" "}
              <code className="text-foreground bg-background px-1 py-0.5 rounded text-[11px]">
                .dev-logs/screenshots/
              </code>{" "}
              showing bounding boxes and confidence scores for each match
              attempt. This is useful for diagnosing image recognition issues
              but increases disk usage.
            </p>
          </div>
        </div>
      </div>

      {/* Device Information */}
      <div className="rounded-lg border border-border">
        <div className="px-4 py-3 border-b border-border bg-muted/50">
          <h3 className="text-sm font-medium flex items-center gap-2">
            <Monitor className="size-4" />
            Device Information
          </h3>
          <p className="text-xs text-muted-foreground">
            Runner device identification details
          </p>
        </div>
        <div className="p-4 space-y-3">
          {deviceInfo ? (
            <>
              <CopyableField
                label="Device ID"
                value={deviceInfo.device_id}
                copied={copiedField === "device_id"}
                onCopy={() =>
                  copyToClipboard(deviceInfo.device_id, "device_id")
                }
              />
              <CopyableField
                label="Device Name"
                value={deviceInfo.device_name}
                copied={copiedField === "device_name"}
                onCopy={() =>
                  copyToClipboard(deviceInfo.device_name, "device_name")
                }
              />
              <CopyableField
                label="Platform"
                value={deviceInfo.platform}
                copied={copiedField === "platform"}
                onCopy={() => copyToClipboard(deviceInfo.platform, "platform")}
              />
            </>
          ) : (
            <p className="text-sm text-muted-foreground">
              {deviceLoading
                ? "Loading device information..."
                : "Device information not available"}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

function CopyableField({
  label,
  value,
  copied,
  onCopy,
}: {
  label: string;
  value: string;
  copied: boolean;
  onCopy: () => void;
}) {
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="min-w-0">
        <span
          data-content-role="label"
          data-content-label="field label"
          className="text-xs text-muted-foreground block"
        >
          {label}
        </span>
        <span
          data-content-role="body-text"
          data-content-label="field value"
          className="text-sm text-foreground font-mono truncate block"
        >
          {value}
        </span>
      </div>
      <button
        onClick={onCopy}
        className="p-1.5 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted transition-colors shrink-0"
        title={`Copy ${label}`}
      >
        {copied ? (
          <Check className="size-3.5 text-green-400" />
        ) : (
          <Copy className="size-3.5" />
        )}
      </button>
    </div>
  );
}
