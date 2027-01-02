"use client";

import { useState } from "react";
import { Cpu, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  RefreshButton,
  absoluteTime,
  relativeTime,
} from "@/components/console";
import { shortReason } from "../settings/_components/shortReason";
import { useModelRouting } from "../_hooks/useModelRouting";
import {
  MODEL_FAMILIES,
  MODEL_ROUTING_LEVELS,
  type ModelFamily,
  type ModelRoutingLevel,
  type ModelRoutingUpdate,
} from "../types";

const LEVEL_COPY: Record<ModelRoutingLevel, { label: string; blurb: string }> =
  {
    high: { label: "High", blurb: "Needs the strongest reasoning." },
    medium: { label: "Medium", blurb: "Ordinary work." },
    low: { label: "Low", blurb: "Small, mechanical work." },
  };

const isFamily = (value: string): value is ModelFamily =>
  (MODEL_FAMILIES as readonly string[]).includes(value);

/**
 * Which model FAMILY each plan difficulty level routes to — plan
 * `2026-10-08-operator-editable-model-family-per-plan-difficulty`.
 *
 * The readers are `/vet-imp-sweep` and `/plan-triage`, and only when started
 * with `--route-by-difficulty`; the panel says so first, because without the
 * flag nothing here is used.
 *
 * The selects are a draft until Save. Under each stands who chose it and the
 * default, and while it is edited the model still in force. After a write the
 * panel shows the backend's own re-read, never what the form sent.
 */
export function ModelRoutingPanel() {
  const {
    routing,
    loading,
    saving,
    error,
    saveError,
    savedAt,
    reload,
    save,
    reset,
  } = useModelRouting();

  const served = routing?.model_selectors ?? null;
  /** Only what the operator changed, so a refresh keeps exactly that. */
  const [edits, setEdits] = useState<Record<string, string>>({});
  const draft = served && { ...served, ...edits };
  /** The map before the last confirmed write, and whether any of it was chosen. */
  const [before, setBefore] = useState<{
    map: Record<string, string>;
    stored: boolean;
  } | null>(null);

  const canEdit = routing?.can_edit === true;
  const warning = "text-xs text-amber-200";
  const dirty =
    draft != null &&
    served != null &&
    MODEL_ROUTING_LEVELS.some((level) => draft[level] !== served[level]);
  const complete =
    draft != null &&
    MODEL_ROUTING_LEVELS.every((level) => isFamily(draft[level] ?? ""));
  const anyStored =
    routing != null &&
    MODEL_ROUTING_LEVELS.some((level) => routing.sources[level] === "stored");
  const displayOf = (family: string) =>
    routing?.families.find((f) => f.family === family)?.display ?? family;

  const write = async (send: () => Promise<boolean>) => {
    const was = served ? { map: served, stored: anyStored } : null;
    if (await send()) {
      setBefore(was);
      setEdits({});
    }
  };

  const saveMap = (map: Record<string, string>) =>
    write(() =>
      save(
        Object.fromEntries(
          MODEL_ROUTING_LEVELS.map((level) => [level, map[level]])
        ) as ModelRoutingUpdate
      )
    );

  const canChangeBack =
    before !== null &&
    (!before.stored ||
      MODEL_ROUTING_LEVELS.every((level) => isFamily(before.map[level] ?? "")));
  const describe = (map: Record<string, string>) =>
    MODEL_ROUTING_LEVELS.map(
      (level) =>
        `${LEVEL_COPY[level].label}: ${displayOf(map[level] ?? "unknown")}`
    ).join(", ");

  return (
    <section
      className="flex flex-col gap-3 rounded-lg border border-border bg-card p-3 sm:p-4"
      aria-labelledby="model-routing-heading"
      data-testid="model-routing"
    >
      <div className="space-y-1">
        <div className="flex items-start gap-2">
          <Cpu
            className="mt-0.5 size-4 shrink-0 text-muted-foreground"
            aria-hidden
          />
          <h3
            id="model-routing-heading"
            className="min-w-0 flex-1 text-sm font-semibold"
          >
            Model for each plan difficulty
          </h3>
          <RefreshButton
            onRefresh={reload}
            label="Refresh: Model for each plan difficulty"
            title="Reads again what is in force. Changes you have not saved are kept."
            data-testid="model-routing-refresh"
          />
        </div>
        <p className="text-xs">
          Only used when <code>/vet-imp-sweep</code> or{" "}
          <code>/plan-triage</code> is started with{" "}
          <code className="whitespace-nowrap">--route-by-difficulty</code>.
          Without it, they use the session&apos;s own model.
        </p>
        <p className="text-xs text-muted-foreground">
          Each choice means the newest model of that family. The library rates a
          plan&apos;s difficulty from its text, unless the plan states it.
        </p>
      </div>

      {loading && !routing ? (
        <Skeleton className="h-28 w-full" />
      ) : !routing || !draft ? (
        <p className={warning} data-testid="model-routing-unknown">
          The models could not be read{error ? ` (${shortReason(error)})` : ""},
          so what is in force is unknown. Press refresh.
        </p>
      ) : (
        <>
          <div className="grid gap-3 lg:grid-cols-3">
            {MODEL_ROUTING_LEVELS.map((level) => {
              const value = draft[level] ?? "";
              const inForce = served?.[level] ?? "";
              const standard = routing.default_selectors[level];
              const source = routing.sources[level];
              const changed = value !== inForce;
              return (
                <div
                  key={level}
                  className="min-w-0 space-y-1"
                  data-testid={`model-routing-row-${level}`}
                >
                  <label
                    htmlFor={`model-routing-${level}`}
                    className="block text-xs"
                  >
                    <span className="font-medium">
                      {LEVEL_COPY[level].label}
                    </span>{" "}
                    <span className="text-muted-foreground">
                      {LEVEL_COPY[level].blurb}
                    </span>
                  </label>
                  <select
                    id={`model-routing-${level}`}
                    className="input"
                    value={value}
                    disabled={!canEdit || saving}
                    aria-describedby={`model-routing-${level}-source`}
                    onChange={(e) =>
                      setEdits(({ [level]: _was, ...others }) =>
                        // Back to what is in force is not an edit.
                        e.target.value === inForce
                          ? others
                          : { ...others, [level]: e.target.value }
                      )
                    }
                    data-testid={`model-routing-select-${level}`}
                  >
                    {/* A served value outside the vocabulary stays visible
                        rather than being silently replaced by the first option. */}
                    {!isFamily(value) && (
                      <option value={value} disabled>
                        {value || "unknown"} (not recognised)
                      </option>
                    )}
                    {MODEL_FAMILIES.map((family) => (
                      <option key={family} value={family}>
                        {displayOf(family)}
                      </option>
                    ))}
                  </select>
                  <p
                    id={`model-routing-${level}-source`}
                    className="text-xs text-muted-foreground"
                  >
                    {changed && (
                      <span
                        className="block text-foreground"
                        data-testid={`model-routing-changed-${level}`}
                      >
                        Not saved. In force now: {displayOf(inForce)}.
                      </span>
                    )}
                    <span data-testid={`model-routing-source-${level}`}>
                      {source === "default"
                        ? "The default. Nobody has changed it."
                        : source === "stored"
                          ? `Your choice. Default: ${standard ? displayOf(standard) : "unknown"}.`
                          : "Who chose this is unknown."}
                    </span>
                  </p>
                </div>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              onClick={() => void saveMap(draft)}
              disabled={!canEdit || !dirty || !complete || saving}
              data-testid="model-routing-save"
            >
              {saving && <Loader2 className="size-3.5 animate-spin" />}
              {saving ? "Saving…" : "Save"}
            </Button>
            {dirty && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => setEdits({})}
                disabled={saving}
                data-testid="model-routing-discard"
              >
                Discard changes
              </Button>
            )}
            {anyStored && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => void write(reset)}
                disabled={!canEdit || saving}
                data-testid="model-routing-reset"
              >
                Back to defaults
              </Button>
            )}
            <p className="min-w-0 basis-48 grow text-xs text-muted-foreground">
              A saved change counts from the next sweep. A sweep that is just
              starting may stop; start it again.
            </p>
          </div>

          {!canEdit && (
            <p className="text-xs" data-testid="model-routing-readonly">
              You can look but not change this: your account has no personal
              organization, so the defaults always apply.
            </p>
          )}

          <div role="status" className="empty:hidden">
            {savedAt && !dirty && !saveError && served && (
              <div
                className="flex flex-wrap items-center gap-2 text-xs"
                data-testid="model-routing-saved"
              >
                <span>
                  Saved. In force now: {describe(served)}.
                  {before && ` Before: ${describe(before.map)}.`}
                </span>
                {before && canChangeBack && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!canEdit || saving}
                    onClick={() =>
                      void (before.stored ? saveMap(before.map) : write(reset))
                    }
                    data-testid="model-routing-change-back"
                  >
                    Change back
                  </Button>
                )}
              </div>
            )}
          </div>

          {saveError && (
            <p className={warning} data-testid="model-routing-save-error">
              The change was not confirmed ({shortReason(saveError)}). Press
              refresh to see what is in force.
            </p>
          )}

          {error && (
            <p className={warning} data-testid="model-routing-error">
              The last refresh failed ({shortReason(error)}). This is what was
              read before it.
            </p>
          )}

          {routing.updated_at && (
            <p
              className="text-xs text-muted-foreground"
              data-testid="model-routing-updated"
            >
              Last changed {relativeTime(routing.updated_at)} (
              {absoluteTime(routing.updated_at)}).
            </p>
          )}
        </>
      )}
    </section>
  );
}
