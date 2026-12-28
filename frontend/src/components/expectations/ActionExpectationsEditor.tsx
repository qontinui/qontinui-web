"use client";

import React from "react";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Input } from "@/components/ui/input";
import { Card } from "@/components/ui/card";
import { Camera } from "lucide-react";
import type { ActionExpectations } from "@/lib/expectations/types";
import { toWholeNumber } from "@/lib/action-schema/shared/whole-number";

interface ActionExpectationsEditorProps {
  expectations: ActionExpectations | undefined;
  onChange: (expectations: ActionExpectations) => void;
  actionType: string;
  /** How often to try again, or undefined when the action sets none */
  retryCount: number | undefined;
  onRetryCountChange: (count: number | undefined) => void;
}

/** Action types that only look at the screen, so a further try changes nothing. */
const ONLY_LOOKS = ["FIND", "FIND_STATE", "VANISH", "SCREENSHOT"];

function describeRetries(actionType: string, retryCount: number | undefined) {
  const onlyLooks = ONLY_LOOKS.includes(actionType);
  if (retryCount === undefined) {
    return onlyLooks
      ? "Uses the run's default, unless it waited for a timeout"
      : "Not repeated after it has acted, unless you set a number";
  }
  if (retryCount === 0) return "1 try in all";
  const total = `${retryCount + 1} tries in all`;
  return onlyLooks
    ? total
    : `${total}. Each further try does the whole action again.`;
}

/**
 * Editor for per-action expectation settings
 *
 * Compact design suitable for the action properties sidebar.
 * Provides controls for:
 * - Terminal on failure behavior
 * - Checkpoint capture settings
 * - How often to try again
 */
export function ActionExpectationsEditor({
  expectations,
  onChange,
  actionType,
  retryCount,
  onRetryCountChange,
}: ActionExpectationsEditorProps) {
  const current = expectations || {};

  const updateField = <K extends keyof ActionExpectations>(
    field: K,
    value: ActionExpectations[K]
  ) => {
    onChange({
      ...current,
      [field]: value,
    });
  };

  return (
    <Card className="border-border-default bg-surface-raised/50 p-4">
      <div className="space-y-4">
        {/* Header */}
        <div className="flex items-center gap-2 text-brand-primary">
          <Camera className="w-4 h-4" />
          <h4 className="text-sm font-medium">Action Expectations</h4>
        </div>

        {/* Terminal on Failure */}
        <div className="flex items-center justify-between">
          <div className="space-y-0.5 flex-1 pr-2">
            <Label className="text-xs text-text-muted">
              Terminal on Failure
            </Label>
            <p className="text-xs text-text-muted">
              Stop workflow if this action fails
            </p>
          </div>
          <Switch
            checked={current.is_terminal_on_failure ?? false}
            onCheckedChange={(checked) =>
              updateField("is_terminal_on_failure", checked)
            }
          />
        </div>

        {/* Checkpoint on Failure */}
        <div className="flex items-center justify-between">
          <div className="space-y-0.5 flex-1 pr-2">
            <Label className="text-xs text-text-muted">
              Capture on Failure
            </Label>
            <p className="text-xs text-text-muted">
              Capture checkpoint when action fails
            </p>
          </div>
          <Switch
            checked={current.capture_checkpoint_on_failure ?? false}
            onCheckedChange={(checked) =>
              updateField("capture_checkpoint_on_failure", checked)
            }
          />
        </div>

        {/* Checkpoint After Success */}
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <div className="space-y-0.5 flex-1 pr-2">
              <Label className="text-xs text-text-muted">
                Capture After Action
              </Label>
              <p className="text-xs text-text-muted">
                Capture checkpoint after action completes
              </p>
            </div>
            <Switch
              checked={current.capture_checkpoint_after ?? false}
              onCheckedChange={(checked) =>
                updateField("capture_checkpoint_after", checked)
              }
            />
          </div>

          {/* Checkpoint Name (only shown if capture_checkpoint_after is true) */}
          {current.capture_checkpoint_after && (
            <div className="space-y-2 pl-4 border-l-2 border-border-default">
              <Label className="text-xs text-text-muted">Checkpoint Name</Label>
              <Input
                type="text"
                placeholder="Enter checkpoint name"
                value={current.checkpoint_name || ""}
                onChange={(e) => updateField("checkpoint_name", e.target.value)}
                className="bg-transparent border-border-default text-sm"
              />
            </div>
          )}
        </div>

        {/* Retry Configuration */}
        <div className="space-y-2 pt-3 border-t border-border-default">
          <Label htmlFor="retry-count" className="text-xs text-text-muted">
            If this fails, try again
          </Label>
          <div className="flex items-center gap-2">
            <Input
              id="retry-count"
              type="number"
              min="0"
              step="1"
              value={retryCount ?? ""}
              onChange={(e) =>
                onRetryCountChange(toWholeNumber(e.target.value))
              }
              aria-describedby="retry-count-help"
              className="bg-transparent border-border-default text-sm"
            />
            <span className="text-xs text-text-muted">times</span>
          </div>
          <p id="retry-count-help" className="text-xs text-text-muted">
            {describeRetries(actionType, retryCount)}
          </p>
        </div>

        {/* Max Duration */}
        <div className="space-y-2 pt-3 border-t border-border-default">
          <Label className="text-xs text-text-muted">Max Duration (ms)</Label>
          <Input
            type="number"
            min="0"
            step="100"
            placeholder="Inherit from global"
            value={current.max_duration_ms ?? ""}
            onChange={(e) =>
              updateField(
                "max_duration_ms",
                e.target.value ? parseInt(e.target.value) : undefined
              )
            }
            className="bg-transparent border-border-default text-sm"
          />
          <p className="text-xs text-text-muted">
            Override global max action duration
          </p>
        </div>

        {/* Expected State After */}
        <div className="space-y-2 pt-3 border-t border-border-default">
          <Label className="text-xs text-text-muted">
            Expected State After
          </Label>
          <Input
            type="text"
            placeholder="State name"
            value={current.expected_state_after || ""}
            onChange={(e) =>
              updateField("expected_state_after", e.target.value)
            }
            className="bg-transparent border-border-default text-sm"
          />
          <p className="text-xs text-text-muted">
            State that should be active after this action
          </p>
        </div>
      </div>
    </Card>
  );
}
