"use client";

import React, { useRef, useState } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import type {
  ModelOverrideConfig,
  ModelOverrides,
} from "@/types/unified-workflow";
import { MODELS_BY_PROVIDER, PROVIDER_OPTIONS } from "@qontinui/workflow-utils";
import {
  hiddenFields,
  modelLabel,
  overriddenPhases,
  phaseLabel,
  unrecoverableOverrides,
} from "../phaseOverrides";
import { ConfirmBody, Lines } from "./ConfirmBody";

const SIZES = {
  /** The stage form. */
  compact: {
    row: "gap-1.5",
    label: "text-[10px] text-zinc-500 w-20",
    control: "h-6 px-1.5 text-[10px]",
    value: "text-[10px] text-zinc-400",
  },
  /** The workflow settings panel. */
  regular: {
    row: "gap-2",
    label: "text-[11px] text-zinc-400 w-24",
    control: "h-7 px-2 text-[11px]",
    value: "text-[11px] text-zinc-400",
  },
};

type Size = keyof typeof SIZES;

/**
 * One row per phase in `phaseKeys`, and one for every other phase that has something
 * set. Such a row stays after its last value is cleared, so the value can be chosen
 * again. A line under the row names what its controls do not show.
 */
export function PhaseOverrideRows({
  overrides,
  phaseKeys,
  size,
  onChange,
}: {
  overrides: ModelOverrides;
  phaseKeys: string[];
  size: Size;
  onChange: (
    phaseKey: string,
    field: "provider" | "model",
    value: string
  ) => void;
}) {
  const style = SIZES[size];
  const selectClass = `flex-1 min-w-0 ${style.control} bg-zinc-800 border border-zinc-700 rounded text-zinc-200 focus:outline-none focus:ring-1 focus:ring-zinc-600`;
  const [shown, setShown] = useState(phaseKeys);
  const added = overriddenPhases(overrides).filter(
    (key) => !shown.includes(key)
  );
  const keys = [...shown, ...added];
  if (added.length > 0) setShown(keys);

  return keys.map((key) => {
    const phase = overrides[key as keyof ModelOverrides] as
      | ModelOverrideConfig
      | null
      | undefined;
    const label = phaseLabel(key);
    const provider = phase?.provider ?? "";
    const model = phase?.model ?? "";
    const models = provider ? MODELS_BY_PROVIDER[provider] : undefined;
    const hidden = hiddenFields(phase);
    return (
      <div key={key}>
        <div className={`flex items-center ${style.row}`}>
          <span
            className={`${style.label} flex-shrink-0 truncate`}
            title={label}
          >
            {label}
          </span>
          <select
            aria-label={`${label}: provider`}
            value={provider}
            onChange={(e) => onChange(key, "provider", e.target.value)}
            className={selectClass}
          >
            <option value="">Inherit</option>
            {PROVIDER_OPTIONS.filter((p) => p.value !== "").map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
          {models ? (
            <select
              aria-label={`${label}: model`}
              value={model}
              onChange={(e) => onChange(key, "model", e.target.value)}
              className={selectClass}
            >
              {models.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          ) : (
            <div className={`flex-1 min-w-0 break-words ${style.value}`}>
              {!provider && model ? modelLabel(model) : null}
            </div>
          )}
        </div>
        {hidden.length > 0 && (
          <p className={`${style.value} break-words`}>
            Also set: {hidden.join(", ")}
          </p>
        )}
      </div>
    );
  });
}

/** Removes all overrides. Asks first when this form could not set all of them again. */
export function ResetOverridesButton({
  overrides,
  phaseKeys,
  onReset,
  nextFocus,
  className,
}: {
  overrides: ModelOverrides;
  /** The phases the form always lists. */
  phaseKeys: string[];
  onReset: () => void;
  /** Gets the focus after a confirmed reset, which removes this button. */
  nextFocus: React.RefObject<HTMLElement | null>;
  className: string;
}) {
  const [asking, setAsking] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const lost = unrecoverableOverrides(overrides, phaseKeys);

  return (
    <>
      <button
        ref={button}
        type="button"
        onClick={() => (lost.length > 0 ? setAsking(true) : onReset())}
        className={className}
      >
        Reset
      </button>
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            (button.current ?? nextFocus.current)?.focus();
          }}
        >
          <AlertDialogHeader className="min-w-0 break-words">
            <AlertDialogTitle>Reset all phase overrides?</AlertDialogTitle>
            <ConfirmBody intro="This also removes settings that you cannot enter again here:">
              <Lines lines={lost} />
            </ConfirmBody>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={onReset}>
              Reset overrides
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
