"use client";

import { useId } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

const TARGETS = {
  lastFindResult: {
    label: "Last Find Result",
    create: () => ({ type: "lastFindResult" }),
  },
  currentPosition: {
    label: "Current Position",
    create: () => ({ type: "currentPosition" }),
  },
  coordinates: {
    label: "Coordinates",
    create: () => ({ type: "coordinates", coordinates: { x: 0, y: 0 } }),
  },
  image: {
    label: "Image",
    create: () => ({ type: "image", imageIds: [] }),
  },
};

export type TargetFieldType = keyof typeof TARGETS;

interface TargetFieldsProps {
  label: string;
  /** The action's target config, or undefined when it has none */
  target: unknown;
  /** The kinds of target to offer */
  types: TargetFieldType[];
  onChange: (target: Record<string, unknown>) => void;
}

/**
 * Chooses where a mouse action happens, with inputs for coordinates. The
 * caller adds the image selection when it offers "image".
 */
export function TargetFields({
  label,
  target,
  types,
  onChange,
}: TargetFieldsProps) {
  const id = useId();
  const { type, coordinates } = (target ?? {}) as {
    type?: string;
    coordinates?: { x?: number; y?: number } | null;
  };
  const offered = types.find((offeredType) => offeredType === type);
  const point = { x: coordinates?.x ?? 0, y: coordinates?.y ?? 0 };

  return (
    <>
      <div className="space-y-2">
        <Label htmlFor={id} className="text-xs text-text-muted">
          {label}
        </Label>
        <Select
          value={offered ?? ""}
          onValueChange={(value) =>
            onChange(TARGETS[value as TargetFieldType].create())
          }
        >
          <SelectTrigger
            id={id}
            className="bg-transparent border-border-default"
          >
            <SelectValue
              placeholder={
                type ? "Another kind of target" : "Select where this happens"
              }
            />
          </SelectTrigger>
          <SelectContent className="bg-surface-raised border-border-default">
            {types.map((offeredType) => (
              <SelectItem key={offeredType} value={offeredType}>
                {TARGETS[offeredType].label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {type === "coordinates" &&
        (["x", "y"] as const).map((axis) => (
          <div key={axis} className="space-y-2">
            <Label
              htmlFor={`${id}-${axis}`}
              className="text-xs text-text-muted"
            >
              {axis.toUpperCase()} Coordinate
            </Label>
            <Input
              id={`${id}-${axis}`}
              type="number"
              value={point[axis]}
              onChange={(e) =>
                onChange({
                  type: "coordinates",
                  coordinates: {
                    ...point,
                    [axis]: Number.parseInt(e.target.value) || 0,
                  },
                })
              }
              className="bg-transparent border-border-default"
            />
          </div>
        ))}
    </>
  );
}
