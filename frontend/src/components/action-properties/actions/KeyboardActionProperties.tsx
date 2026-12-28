"use client";

import { Label } from "@/components/ui/label";
import { SpecialKeysSelector } from "@/components/special-keys-selector";
import { keyFields } from "@/lib/action-schema/shared/library-fields";
import { describeKeys } from "@/lib/action-schema/shared/input-summary";
import { ActionPropertiesComponentProps } from "../types";
import { TimingProperties } from "../TimingProperties";

/**
 * Properties component for KEY_PRESS, KEY_DOWN, and KEY_UP actions.
 */
export function KeyboardActionProperties({
  action,
  updateConfig,
}: ActionPropertiesComponentProps) {
  const selected = describeKeys(action.config);

  return (
    <>
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <Label className="text-xs text-text-muted">Key</Label>
          <SpecialKeysSelector
            onInsertKey={(key) => {
              const { keys, ...others } = keyFields(action.type, key);
              updateConfig("keys", keys, others);
            }}
          />
        </div>
        {selected ? (
          <div className="p-2 bg-surface-raised/50 rounded-md border border-border-default">
            <div className="text-xs text-text-muted mb-1">Selected key:</div>
            <div className="text-sm font-mono text-text-default">
              {selected}
            </div>
          </div>
        ) : (
          <p className="text-xs text-text-muted">
            Select a key from the dropdown above
          </p>
        )}
      </div>

      <TimingProperties action={action} updateConfig={updateConfig} />
    </>
  );
}
