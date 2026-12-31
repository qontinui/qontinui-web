import { useState, useEffect, useCallback, useRef } from "react";
import {
  useRunnerHealth,
  useRunnerApi,
  runnerFailureMessage,
  type AiSettings,
  type AiSettingsView,
  type RunnerApi,
} from "@/lib/runner-api";
import { toast } from "sonner";
import type {
  AiProvider,
  ClaudeCliConfig,
  ClaudeApiConfig,
  GeminiCliConfig,
  GeminiApiConfig,
} from "../types";

/** The three roster keys a save sends only when the user edited them. */
const ROSTER_KEYS = [
  "config_dir",
  "account_selection_mode",
  "account_selection_pinned",
] as const;
type RosterKey = (typeof ROSTER_KEYS)[number];
type RosterBaseline = Partial<Record<RosterKey, unknown>>;

/**
 * Read-only keys the runner derives and serves beside the stored settings.
 * Each is tracked on its own: an absent key is UNKNOWN (older runner), and
 * `fleet === null` means "the fleet has no opinion" — different things.
 */
export interface DerivedAccountSelection {
  effective?: string;
  source?: "fleet" | "local" | "pinned";
  /** undefined = key absent (UNKNOWN); null = no fleet opinion. */
  fleet?: string | null;
  /**
   * The runner reports that coord has NOT yet answered the fleet domain, so
   * its null fleet value means "not yet asked": `fleet` is left UNKNOWN and an
   * unpinned `source` too (the local mode applies until the first answer).
   */
  fleetUnread?: boolean;
}

/** How often the read-out is re-read while the fleet domain is unread. */
export const FLEET_UNREAD_REFRESH_MS = 5000;

function readDerived(view: AiSettingsView): DerivedAccountSelection {
  const d: DerivedAccountSelection = {};
  if (typeof view.effective_account_selection_mode === "string")
    d.effective = view.effective_account_selection_mode;
  if (
    view.account_selection_source === "fleet" ||
    view.account_selection_source === "local" ||
    view.account_selection_source === "pinned"
  )
    d.source = view.account_selection_source;
  if ("fleet_account_selection_mode" in view)
    d.fleet = view.fleet_account_selection_mode ?? null;
  // Only an explicit `false` is "not yet asked" (an absent key is an older
  // runner, which keeps its own claim). A non-null fleet value can only have
  // come from coord, so it IS an answer whatever the flag says. A pinned
  // source stays: no fleet answer can change it. Same rule as the runner's
  // own Settings page and env capture (`reported_selection_source`).
  if (view.fleet_account_selection_answered === false && d.fleet === null) {
    d.fleetUnread = true;
    delete d.fleet;
    if (d.source !== "pinned") delete d.source;
  }
  return d;
}

function rosterOf(cli: Record<string, unknown>): RosterBaseline {
  const out: RosterBaseline = {};
  for (const k of ROSTER_KEYS) if (k in cli) out[k] = cli[k];
  return out;
}

export function useAiSettings() {
  const runnerApi = useRunnerApi();
  const { isLoading: healthLoading, isOffline } = useRunnerHealth();

  const [loading, setLoading] = useState(true);
  // The runner whose settings are in the form, set only after getAiSettings
  // succeeded: a save from defaults, or from another runner's values, would
  // overwrite the stored document with values the user never saw. The PUT
  // keeps every section it is not sent, so the page sends only its own.
  const [loadedFrom, setLoadedFrom] = useState<RunnerApi | null>(null);
  const loaded = loadedFrom === runnerApi;
  const [loadError, setLoadError] = useState<string | null>(null);
  const [derived, setDerived] = useState<DerivedAccountSelection>({});
  // Loaded/saved roster values: a key is sent only when the form differs.
  const [baseline, setBaseline] = useState<RosterBaseline>({});
  // Last CALL wins: every load and post-save refresh takes a token, and a
  // response whose token is no longer current is ignored.
  const requestSeq = useRef(0);
  // Post-save refreshes sequence separately: bumping requestSeq there would
  // strand an in-flight load's `loading` flag, which only its own call clears.
  const refreshSeq = useRef(0);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);

  const [provider, setProvider] = useState<AiProvider>("claude_cli");

  const [claudeCli, setClaudeCli] = useState<ClaudeCliConfig>({
    execution_mode: "auto",
    custom_path: null,
    timeout_seconds: 600,
    config_dir: null,
  });

  const [claudeApi, setClaudeApi] = useState<ClaudeApiConfig>({
    model: "claude-sonnet-4",
    max_tokens: 4096,
  });

  const [geminiCli, setGeminiCli] = useState<GeminiCliConfig>({
    execution_mode: "auto",
    custom_path: null,
    timeout_seconds: 600,
    auth_method: "oauth",
    model: "gemini-3-flash",
  });

  const [geminiApi, setGeminiApi] = useState<GeminiApiConfig>({
    model: "gemini-3-flash",
    max_output_tokens: 8192,
    temperature: 0.7,
  });

  const [autoRefineVideoIterations, setAutoRefineVideoIterations] = useState(3);
  const [interactiveSessionsEnabled, setInteractiveSessionsEnabled] =
    useState(true);

  const [claudeApiKeyConfigured, setClaudeApiKeyConfigured] = useState(false);
  const [claudeApiKeyInput, setClaudeApiKeyInput] = useState("");
  const [geminiApiKeyConfigured, setGeminiApiKeyConfigured] = useState(false);
  const [geminiApiKeyInput, setGeminiApiKeyInput] = useState("");

  const loadSettings = useCallback(async () => {
    const token = ++requestSeq.current;
    try {
      setLoading(true);
      setLoadedFrom(null);
      setLoadError(null);
      const view = await runnerApi.getAiSettings();
      if (token !== requestSeq.current) return;
      // Derived keys live beside the stored document, never inside it.
      const settings: AiSettings = view;
      setDerived(readDerived(view));
      setBaseline(rosterOf(settings.claude_cli));
      setProvider(settings.provider);
      setClaudeCli(settings.claude_cli);
      setClaudeApi(settings.claude_api);
      setGeminiCli(settings.gemini_cli);
      setGeminiApi(settings.gemini_api);
      setAutoRefineVideoIterations(settings.auto_refine_video_after_iterations);
      setInteractiveSessionsEnabled(settings.interactive_sessions_enabled);

      const [claudeKeyResult, geminiKeyResult] = await Promise.all([
        runnerApi.hasAiApiKey("claude_api").catch(() => ({ has_key: false })),
        runnerApi.hasAiApiKey("gemini_api").catch(() => ({ has_key: false })),
      ]);
      if (token !== requestSeq.current) return;
      setClaudeApiKeyConfigured(claudeKeyResult.has_key);
      setGeminiApiKeyConfigured(geminiKeyResult.has_key);
      setLoadedFrom(runnerApi);
    } catch (err) {
      if (token !== requestSeq.current) return;
      const msg = runnerFailureMessage(err, "Failed to load AI settings");
      setLoadError(msg);
      toast.error(msg);
    } finally {
      if (token === requestSeq.current) setLoading(false);
    }
  }, [runnerApi]);

  useEffect(() => {
    if (isOffline) return;
    loadSettings();
    const seq = requestSeq;
    return () => {
      // An answer still on its way belongs to the runner just left.
      seq.current++;
    };
  }, [isOffline, loadSettings]);

  // While coord has not answered the fleet domain, re-read the derived
  // read-out (never the form) until the runner reports an answer, so the page
  // picks up the fleet's value or its "no opinion" without a reload. One read
  // at a time: the next is scheduled only once this one settles, so a runner
  // slower than the interval still lands its answer instead of having it
  // superseded by the next tick. A poll never bumps a counter, so it cannot
  // strand a save's follow-up read; it yields to any load or save refresh
  // that started while it was in flight.
  const fleetUnread = derived.fleetUnread === true;
  useEffect(() => {
    if (!fleetUnread || isOffline) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      const loadSeq = requestSeq.current;
      const refreshAtStart = refreshSeq.current;
      try {
        const refreshed = await runnerApi.getAiSettings();
        if (
          !cancelled &&
          loadSeq === requestSeq.current &&
          refreshAtStart === refreshSeq.current
        ) {
          setDerived(readDerived(refreshed));
        }
      } catch {
        /* keep the previous derived values; the next tick retries */
      }
      if (!cancelled) timer = setTimeout(tick, FLEET_UNREAD_REFRESH_MS);
    };
    timer = setTimeout(tick, FLEET_UNREAD_REFRESH_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [fleetUnread, isOffline, runnerApi]);

  // The account-selection edits the form holds that the runner has not seen.
  const rosterDirty =
    (claudeCli.account_selection_mode !== undefined &&
      claudeCli.account_selection_mode !== baseline.account_selection_mode) ||
    (claudeCli.account_selection_pinned !== undefined &&
      claudeCli.account_selection_pinned !== baseline.account_selection_pinned);

  const handleSave = async () => {
    // Not while a (re)load is in flight: its response lands in the form and
    // baseline mid-PUT and would leave the pair inconsistent.
    if (!loaded || loading) return;
    try {
      setSaving(true);
      // Roster keys are sent only when edited: an absent key keeps the stored
      // value, while an explicit null CLEARS it, so an unedited key is deleted
      // from the body rather than sent as undefined/null.
      const cli: Record<string, unknown> = { ...claudeCli };
      for (const k of ROSTER_KEYS) {
        if (!(k in cli) || cli[k] === baseline[k]) delete cli[k];
      }
      const settings: AiSettings = {
        provider,
        claude_cli: cli as AiSettings["claude_cli"],
        claude_api: claudeApi,
        gemini_cli: geminiCli,
        gemini_api: geminiApi,
        auto_refine_video_after_iterations: autoRefineVideoIterations,
        interactive_sessions_enabled: interactiveSessionsEnabled,
      };
      // A load that starts while the PUT is in flight carries newer form and
      // baseline than this save's snapshot, so detect it by the counter as it
      // stood BEFORE the request.
      const loadSeqAtSave = requestSeq.current;
      await runnerApi.saveAiSettings(settings);
      const loadSupersededSave = requestSeq.current !== loadSeqAtSave;
      // The snapshot that was SENT: an edit made while the save was in flight
      // differs from it, so it stays dirty and is resent next time.
      if (!loadSupersededSave) setBaseline(rosterOf(claudeCli));
      toast.success("AI settings saved");
      // Refresh only the derived read-out (the effective mode may have moved);
      // the form is left alone. Best effort: a failure keeps the old read-out.
      const token = ++refreshSeq.current;
      try {
        if (loadSupersededSave) return;
        const refreshed = await runnerApi.getAiSettings();
        if (
          token === refreshSeq.current &&
          loadSeqAtSave === requestSeq.current
        ) {
          setDerived(readDerived(refreshed));
        }
      } catch {
        /* keep the previous derived values */
      }
    } catch (err) {
      toast.error(runnerFailureMessage(err, "Failed to save AI settings"));
    } finally {
      setSaving(false);
    }
  };

  const handleTestConnection = async () => {
    try {
      setTesting(true);
      const result = await runnerApi.testAiConnection();
      if (result.success) {
        toast.success(result.message || "Connection successful");
      } else {
        toast.error(result.message || "Connection failed");
      }
    } catch (err) {
      toast.error(runnerFailureMessage(err, "Failed to test AI connection"));
    } finally {
      setTesting(false);
    }
  };

  const handleSaveApiKey = async (
    providerKey: string,
    key: string,
    setConfigured: (v: boolean) => void,
    setInput: (v: string) => void
  ) => {
    if (!key.trim()) {
      toast.error("Please enter an API key");
      return;
    }
    try {
      await runnerApi.saveAiApiKey(providerKey, key.trim());
      setConfigured(true);
      setInput("");
      toast.success("API key saved securely");
    } catch (err) {
      toast.error(runnerFailureMessage(err, "Failed to save API key"));
    }
  };

  const handleDeleteApiKey = async (
    providerKey: string,
    setConfigured: (v: boolean) => void
  ) => {
    try {
      await runnerApi.deleteAiApiKey(providerKey);
      setConfigured(false);
      toast.success("API key deleted");
    } catch (err) {
      toast.error(runnerFailureMessage(err, "Failed to delete API key"));
    }
  };

  return {
    healthLoading,
    isOffline,
    // Before the first load of a newly selected runner has started, too.
    loading: loading || (!loaded && loadError === null),
    loaded,
    loadError,
    retryLoad: loadSettings,
    derived,
    rosterDirty,
    saving,
    testing,

    provider,
    setProvider,

    claudeCli,
    setClaudeCli,
    claudeApi,
    setClaudeApi,
    geminiCli,
    setGeminiCli,
    geminiApi,
    setGeminiApi,

    autoRefineVideoIterations,
    setAutoRefineVideoIterations,
    interactiveSessionsEnabled,
    setInteractiveSessionsEnabled,

    claudeApiKeyConfigured,
    setClaudeApiKeyConfigured,
    claudeApiKeyInput,
    setClaudeApiKeyInput,
    geminiApiKeyConfigured,
    setGeminiApiKeyConfigured,
    geminiApiKeyInput,
    setGeminiApiKeyInput,

    handleSave,
    handleTestConnection,
    handleSaveApiKey,
    handleDeleteApiKey,
  };
}
