"use client";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toWholeNumber } from "@/lib/action-schema/shared/whole-number";
import { ActionPropertiesComponentProps } from "../types";
import { TimingProperties } from "../TimingProperties";
import { TargetFields } from "../shared/TargetFields";

/**
 * Properties component for MOUSE_MOVE action. The library needs a target.
 */
export function MouseMoveProperties({
  action,
  updateConfig,
}: ActionPropertiesComponentProps) {
  return (
    <>
      <TargetFields
        label="Target"
        target={action.config.target}
        types={["lastFindResult", "coordinates"]}
        onChange={(target) => updateConfig("target", target)}
      />

      <div className="space-y-2">
        <Label htmlFor="moveDuration" className="text-xs text-text-muted">
          Movement Duration (ms)
        </Label>
        <Input
          id="moveDuration"
          type="number"
          min="0"
          value={toWholeNumber(action.config.moveDuration) ?? 0}
          onChange={(e) =>
            updateConfig("moveDuration", toWholeNumber(e.target.value))
          }
          className="bg-transparent border-border-default"
        />
        <p className="text-xs text-text-muted">
          0 = instant movement, &gt;0 = smooth animation
        </p>
      </div>

      <TimingProperties action={action} updateConfig={updateConfig} />
    </>
  );
}

/**
 * Properties component for MOUSE_DOWN and MOUSE_UP actions. Without a target
 * the library uses the button where the mouse is.
 */
export function MouseButtonProperties({
  action,
  updateConfig,
}: ActionPropertiesComponentProps) {
  const button = (action.config.mouseButton as string | undefined) ?? "LEFT";

  return (
    <>
      <div className="space-y-2">
        <Label htmlFor="mouseButton" className="text-xs text-text-muted">
          Button
        </Label>
        <Select
          value={button}
          onValueChange={(value) => updateConfig("mouseButton", value)}
        >
          <SelectTrigger
            id="mouseButton"
            className="bg-transparent border-border-default"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent className="bg-surface-raised border-border-default">
            <SelectItem value="LEFT">Left</SelectItem>
            <SelectItem value="RIGHT">Right</SelectItem>
            <SelectItem value="MIDDLE">Middle</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <TargetFields
        label="Target (Optional)"
        target={action.config.target ?? { type: "currentPosition" }}
        types={["currentPosition", "lastFindResult", "coordinates"]}
        onChange={(target) => updateConfig("target", target)}
      />

      <TimingProperties action={action} updateConfig={updateConfig} />
    </>
  );
}

/**
 * Properties component for DOUBLE_CLICK and RIGHT_CLICK actions. Without a
 * target the library clicks where the mouse is.
 */
export function SimpleClickProperties({
  action,
  updateConfig,
}: ActionPropertiesComponentProps) {
  return (
    <>
      <TargetFields
        label="Target"
        target={action.config.target ?? { type: "currentPosition" }}
        types={["lastFindResult", "currentPosition", "coordinates"]}
        onChange={(target) => updateConfig("target", target)}
      />

      <TimingProperties action={action} updateConfig={updateConfig} />
    </>
  );
}
