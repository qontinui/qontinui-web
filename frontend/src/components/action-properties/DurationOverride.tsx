"use client";

import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Plus, X } from "lucide-react";
import {
  getFindOverride,
  withFindOverride,
} from "@/lib/action-schema/shared/find-overrides";
import type { ActionPropertiesComponentProps } from "./types";

type DurationOverrideProps = Pick<
  ActionPropertiesComponentProps,
  "action" | "updateConfig"
>;

/**
 * Reusable duration/timeout override component for FIND actions.
 * Controls how long the action will search before giving up. Without it the
 * library looks at the screen once.
 */
export function DurationOverride({
  action,
  updateConfig,
}: DurationOverrideProps) {
  const config = action.config as Record<string, unknown>;
  const timeout = getFindOverride(config, "timeout");

  // The flat field is cleared so that an old value cannot come back.
  const setTimeoutOverride = (value: number | undefined) =>
    updateConfig("searchOptions", withFindOverride(config, "timeout", value), {
      timeout: undefined,
    });

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <Label className="text-xs text-text-muted">
          Find Duration Override (ms)
        </Label>
        {timeout !== undefined ? (
          <Button
            variant="ghost"
            size="sm"
            className="h-5 w-5 p-0 text-text-muted hover:text-red-400"
            onClick={() => setTimeoutOverride(undefined)}
            title="Remove override (look once)"
          >
            <X className="w-3 h-3" />
          </Button>
        ) : (
          <span className="text-xs text-text-muted">(looks once)</span>
        )}
      </div>
      {timeout !== undefined && (
        <div className="space-y-2">
          <Input
            type="number"
            min="0"
            step="100"
            value={timeout}
            onChange={(e) =>
              setTimeoutOverride(
                Math.max(0, Number.parseInt(e.target.value) || 0)
              )
            }
            className="bg-transparent border-border-default"
            placeholder="Duration in milliseconds"
          />
          <div className="text-xs text-text-muted">
            How long to search for the image before timing out
          </div>
        </div>
      )}
      {timeout === undefined && (
        <Button
          variant="ghost"
          size="sm"
          className="w-full h-6 text-xs text-brand-primary hover:text-brand-primary/80 hover:bg-brand-primary/10"
          onClick={() => setTimeoutOverride(3000)}
        >
          <Plus className="w-3 h-3 mr-1" />
          Set Override
        </Button>
      )}
    </div>
  );
}
