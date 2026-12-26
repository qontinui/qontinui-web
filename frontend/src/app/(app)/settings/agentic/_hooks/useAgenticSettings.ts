import { useState } from "react";
import {
  runnerFailureMessage,
  useRunnerHealth,
  type AgenticSettings,
  type RunnerApi,
} from "@/lib/runner-api";
import { toast } from "sonner";
import { useRunnerDocument } from "../../_hooks/useRunnerDocument";
import {
  DEFAULT_COMPRESSION,
  DEFAULT_RETRY,
  DEFAULT_ROUTING,
  type CompressionSettings,
  type RetrySettings,
  type RoutingSettings,
} from "../types";

const loadAgenticSettings = (api: RunnerApi) => api.getAgenticSettings();

export function useAgenticSettings() {
  const { isLoading: healthLoading, isOffline } = useRunnerHealth();
  const {
    runnerApi,
    document: settings,
    error: loadError,
    loading,
    edit,
    reload,
  } = useRunnerDocument<AgenticSettings>(
    loadAgenticSettings,
    isOffline,
    "Failed to load agentic settings"
  );
  const [saving, setSaving] = useState(false);

  const setCompression = (compression: CompressionSettings) =>
    edit((doc) => ({ ...doc, compression }));
  const setRetry = (retry: RetrySettings) => edit((doc) => ({ ...doc, retry }));
  const setRouting = (routing: RoutingSettings) =>
    edit((doc) => ({ ...doc, routing }));

  const handleSave = async () => {
    if (!settings) return;
    try {
      setSaving(true);
      await runnerApi.saveAgenticSettings(settings);
      toast.success("Agentic settings saved");
    } catch (err) {
      toast.error(runnerFailureMessage(err, "Failed to save agentic settings"));
    } finally {
      setSaving(false);
    }
  };

  const handleResetDefaults = () => {
    if (!settings) return;
    // Over the loaded sections: a field without a default here is kept.
    edit((doc) => ({
      ...doc,
      compression: { ...doc.compression, ...DEFAULT_COMPRESSION },
      retry: { ...doc.retry, ...DEFAULT_RETRY },
      routing: { ...doc.routing, ...DEFAULT_ROUTING },
    }));
    toast.info("Settings reset to defaults (not saved yet)");
  };

  return {
    healthLoading,
    isOffline,
    loading,
    loaded: settings !== null,
    loadError,
    retryLoad: reload,
    saving,
    compression: settings?.compression ?? DEFAULT_COMPRESSION,
    setCompression,
    retry: settings?.retry ?? DEFAULT_RETRY,
    setRetry,
    routing: settings?.routing ?? DEFAULT_ROUTING,
    setRouting,
    handleSave,
    handleResetDefaults,
  };
}
