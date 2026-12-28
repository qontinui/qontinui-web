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
import { ActionPropertiesComponentProps } from "../types";
import { TimingProperties } from "../TimingProperties";
import type { ScrollActionConfig } from "@/lib/action-schema/configs/mouse-actions";

/**
 * Properties component for SCROLL action.
 */
export function ScrollActionProperties({
  action,
  updateConfig,
}: ActionPropertiesComponentProps) {
  const config = action.config as unknown as ScrollActionConfig;

  return (
    <>
      <div className="space-y-2">
        <Label className="text-xs text-text-muted">Direction</Label>
        <Select
          value={(config.direction as string) || "down"}
          onValueChange={(value) => updateConfig("direction", value)}
        >
          <SelectTrigger className="bg-transparent border-border-default">
            <SelectValue />
          </SelectTrigger>
          <SelectContent className="bg-surface-raised border-border-default">
            <SelectItem value="up">Up</SelectItem>
            <SelectItem value="down">Down</SelectItem>
            <SelectItem value="left">Left</SelectItem>
            <SelectItem value="right">Right</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <div className="space-y-2">
        <Label className="text-xs text-text-muted">Amount (scroll units)</Label>
        <Input
          type="number"
          min="1"
          value={config.clicks || 3}
          onChange={(e) =>
            updateConfig("clicks", Number.parseInt(e.target.value))
          }
          className="bg-transparent border-border-default"
        />
      </div>

      <TimingProperties action={action} updateConfig={updateConfig} />
    </>
  );
}
