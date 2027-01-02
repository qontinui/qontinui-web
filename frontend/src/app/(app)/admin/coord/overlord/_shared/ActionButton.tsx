"use client";

/**
 * A button of the overlord's pages that also tells the UI Bridge what pressing
 * it does, so that an automated walk knows which ones only show something.
 */

import { useState } from "react";
import type { ComponentProps } from "react";
import { useUIElement } from "@qontinui/ui-bridge/react";
import { NAVIGATION_ONLY_PROPS } from "@/components/console";
import { Button } from "@/components/ui/button";
import { DestructiveButton } from "@/components/ui/destructive-button";

type Looks = Pick<
  ComponentProps<typeof Button>,
  "variant" | "size" | "className" | "disabled"
>;

export interface ActionButtonProps extends Looks {
  /** Its test id, and its id on the UI Bridge. */
  id: string;
  /** What is written on it. */
  label: string;
  /** What pressing it does, in one sentence; also shown on hover. */
  does: string;
  /**
   * `read`: it shows something. `write`: it changes something, and that can be
   * taken back. `destructive`: only the click of a person does it.
   */
  effect: "read" | "write" | "destructive";
  onPress: () => unknown;
  /** Written on it, unless it only shows something, until its press is done. */
  sending?: string;
}

export function ActionButton({
  id,
  label,
  does,
  effect,
  onPress,
  sending = "Saving…",
  disabled = false,
  ...looks
}: ActionButtonProps) {
  const [pressed, setPressed] = useState(false);
  const press = async () => {
    setPressed(true);
    try {
      await onPress();
    } finally {
      setPressed(false);
    }
  };
  const words = pressed && effect !== "read" ? sending : label;
  const { ref } = useUIElement({
    id,
    label,
    type: "button",
    customActions: {
      press: {
        id: "press",
        label,
        description: does,
        effect,
        handler: async () => {
          if (disabled) throw new Error("The button is off at the moment.");
          if (effect === "destructive") {
            throw new Error("Only the click of a person does this.");
          }
          await press();
        },
      },
    },
  });
  const shared = {
    ref,
    type: "button" as const,
    size: "sm" as const,
    title: does,
    disabled,
    onClick: () => void press(),
    "data-testid": id,
    ...looks,
  };
  if (effect === "destructive") {
    return <DestructiveButton {...shared}>{words}</DestructiveButton>;
  }
  return (
    <Button
      {...(effect === "read" ? NAVIGATION_ONLY_PROPS : {})}
      variant="outline"
      {...shared}
    >
      {words}
    </Button>
  );
}
