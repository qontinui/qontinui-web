"use client";

import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { Plus, X } from "lucide-react";
import {
  getFindOverride,
  withFindOverride,
} from "@/lib/action-schema/shared/find-overrides";
import type { ActionPropertiesComponentProps } from "./types";

type SimilarityThresholdOverrideProps = Pick<
  ActionPropertiesComponentProps,
  "action" | "updateConfig"
>;

/**
 * Reusable similarity threshold override component for FIND actions.
 */
export function SimilarityThresholdOverride({
  action,
  updateConfig,
}: SimilarityThresholdOverrideProps) {
  const config = action.config as Record<string, unknown>;
  const similarity = getFindOverride(config, "similarity");

  // The flat field is cleared so that an old value cannot come back.
  const setSimilarity = (value: number | undefined) =>
    updateConfig(
      "searchOptions",
      withFindOverride(config, "similarity", value),
      { similarity: undefined }
    );

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <Label className="text-xs text-text-muted">
          Similarity Threshold Override
        </Label>
        {similarity !== undefined ? (
          <Button
            variant="ghost"
            size="sm"
            className="h-5 w-5 p-0 text-text-muted hover:text-red-400"
            onClick={() => setSimilarity(undefined)}
            title="Remove override (use project default)"
          >
            <X className="w-3 h-3" />
          </Button>
        ) : (
          <span className="text-xs text-text-muted">
            (using project default)
          </span>
        )}
      </div>
      {similarity !== undefined && (
        <>
          <Slider
            min={0}
            max={100}
            step={1}
            value={[similarity * 100]}
            onValueChange={(values) => {
              const value = values[0];
              if (value !== undefined) {
                setSimilarity(value / 100);
              }
            }}
            className="w-full"
          />
          <div className="flex justify-between text-xs text-text-muted">
            <span>70%</span>
            <span className="text-text-muted">
              {(similarity * 100).toFixed(0)}%
            </span>
            <span>100%</span>
          </div>
        </>
      )}
      {similarity === undefined && (
        <Button
          variant="ghost"
          size="sm"
          className="w-full h-6 text-xs text-brand-primary hover:text-brand-primary/80 hover:bg-brand-primary/10"
          onClick={() => setSimilarity(0.85)}
        >
          <Plus className="w-3 h-3 mr-1" />
          Set Override
        </Button>
      )}
    </div>
  );
}
