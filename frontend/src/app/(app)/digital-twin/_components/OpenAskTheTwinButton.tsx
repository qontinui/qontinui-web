"use client";

import { useUIElement } from "@qontinui/ui-bridge/react";
import { MessageSquare } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * Opens Ask the Twin: it changes the tab and moves the focus, and never fills
 * in or sends a question. The caller puts it inside `OperatorOnly`, because
 * the panel it leads to is not offered while presenting.
 */
export function OpenAskTheTwinButton({ onClick }: { onClick: () => void }) {
  const { ref } = useUIElement({
    id: "digital-twin-open-ask-the-twin",
    label: "Ask the Twin (opens the Completeness tab at its question box)",
    type: "button",
  });
  return (
    <Button
      ref={ref}
      data-testid="digital-twin-open-ask-the-twin"
      variant="outline"
      size="sm"
      onClick={onClick}
    >
      <MessageSquare aria-hidden="true" className="size-4" />
      Ask the Twin
    </Button>
  );
}
