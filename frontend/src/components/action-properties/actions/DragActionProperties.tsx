"use client";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ImageSelector } from "@/components/image-selector";
import { toWholeNumber } from "@/lib/action-schema/shared/whole-number";
import { ActionPropertiesComponentProps } from "../types";
import { TimingProperties } from "../TimingProperties";
import { TargetFields } from "../shared/TargetFields";
import type { ImageAsset } from "@/contexts/automation-context/types";

/**
 * Properties component for DRAG action: where the drag starts, and the image
 * that it ends on.
 */
export function DragActionProperties({
  action,
  updateConfig,
  images,
}: ActionPropertiesComponentProps) {
  const { source, destination, dragDuration, removedImageTo } = action.config;
  const { type, imageIds } = (destination ?? {}) as {
    type?: string;
    imageIds?: string[];
  };
  const endsElsewhere = destination && type !== "image" && !imageIds?.length;

  return (
    <>
      <TargetFields
        label="From"
        target={source}
        types={["lastFindResult", "coordinates"]}
        onChange={(target) => updateConfig("source", target)}
      />

      <div className="space-y-2">
        <Label className="text-xs text-text-muted">To (Image)</Label>
        {Boolean(removedImageTo) && (
          <div className="mb-2 p-2 bg-red-500/10 border border-red-500/30 rounded text-xs text-red-300">
            <span className="font-medium">Removed Image:</span>{" "}
            {String(removedImageTo)}
            <p className="text-xs text-red-400 mt-1">
              This image was deleted. Please select a new target image.
            </p>
          </div>
        )}
        <ImageSelector
          selectedImage={imageIds?.[0] ?? null}
          onSelectImage={(imageId) =>
            updateConfig(
              "destination",
              { type: "image", imageIds: imageId ? [imageId] : [] },
              { removedImageTo: undefined }
            )
          }
          images={images as ImageAsset[]}
          placeholder={
            endsElsewhere ? "Another kind of target" : "Select target image"
          }
        />
      </div>

      <div className="space-y-2">
        <Label htmlFor="dragDuration" className="text-xs text-text-muted">
          Drag Duration (ms)
        </Label>
        <Input
          id="dragDuration"
          type="number"
          min="0"
          placeholder="Default"
          value={toWholeNumber(dragDuration) ?? ""}
          onChange={(e) =>
            updateConfig("dragDuration", toWholeNumber(e.target.value))
          }
          className="bg-transparent border-border-default"
        />
      </div>

      <TimingProperties action={action} updateConfig={updateConfig} />
    </>
  );
}
