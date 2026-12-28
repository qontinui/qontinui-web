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
import { ImageSelector } from "@/components/image-selector";
import { toWholeNumber } from "@/lib/action-schema/shared/whole-number";
import { ActionPropertiesComponentProps } from "../types";
import { TimingProperties } from "../TimingProperties";
import { TargetFields } from "../shared/TargetFields";
import type { ImageAsset, State } from "@/contexts/automation-context/types";

/**
 * Properties component for CLICK action.
 *
 * Generates target configs that match qontinui-schemas TargetConfig types:
 * - ImageTarget: { type: "image", imageIds: string[] }
 * - LastFindResultTarget: { type: "lastFindResult" }
 * - CurrentPositionTarget: { type: "currentPosition" }
 * - CoordinatesTarget: { type: "coordinates", coordinates: { x, y } }
 */
export function ClickActionProperties({
  action,
  updateConfig,
  images,
  states,
}: ActionPropertiesComponentProps) {
  // Without a target the library clicks where the mouse is
  const target = (action.config.target ?? { type: "currentPosition" }) as {
    type: string;
    imageIds?: string[];
  };

  return (
    <>
      <TargetFields
        label="Target"
        target={target}
        types={["lastFindResult", "currentPosition", "coordinates", "image"]}
        onChange={(next) => updateConfig("target", next)}
      />

      {target.type === "image" && (
        <div className="space-y-2">
          <Label className="text-xs text-text-muted">Select Images</Label>
          <div className="text-xs text-text-muted mb-2">
            This will FIND the selected image(s) and CLICK the best match found.
            Use the state filter to narrow down images.
          </div>
          <ImageSelector
            selectedImages={target.imageIds ?? []}
            onSelectImages={(imageIds) =>
              updateConfig("target", { type: "image", imageIds })
            }
            multiSelect={true}
            images={images as ImageAsset[]}
            states={states as State[]}
            placeholder="Select images to find and click"
            showStateFilter={true}
          />
        </div>
      )}

      <div className="space-y-2">
        <Label className="text-xs text-text-muted">Mouse Button</Label>
        <Select
          value={(action.config.mouseButton as string | undefined) ?? "LEFT"}
          onValueChange={(value) => updateConfig("mouseButton", value)}
        >
          <SelectTrigger className="bg-transparent border-border-default">
            <SelectValue />
          </SelectTrigger>
          <SelectContent className="bg-surface-raised border-border-default">
            <SelectItem value="LEFT">Left Click</SelectItem>
            <SelectItem value="RIGHT">Right Click</SelectItem>
            <SelectItem value="MIDDLE">Middle Click</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <div className="space-y-2">
        <Label className="text-xs text-text-muted">Number of Clicks</Label>
        <Input
          type="number"
          min="1"
          value={action.config.numberOfClicks as number}
          onChange={(e) =>
            updateConfig("numberOfClicks", Number.parseInt(e.target.value))
          }
          className="bg-transparent border-border-default"
        />
      </div>

      <div className="space-y-2">
        <Label htmlFor="pressDuration" className="text-xs text-text-muted">
          Hold Duration (ms)
        </Label>
        <Input
          id="pressDuration"
          type="number"
          min="0"
          placeholder="Default"
          value={toWholeNumber(action.config.pressDuration) ?? ""}
          onChange={(e) =>
            updateConfig("pressDuration", toWholeNumber(e.target.value))
          }
          className="bg-transparent border-border-default"
        />
      </div>

      <TimingProperties action={action} updateConfig={updateConfig} />
    </>
  );
}
