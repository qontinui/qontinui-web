"use client";

import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { NAVIGATION_ONLY_PROPS } from "@/components/console";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";

/** One line that says the main thing and opens in place to say the rest. */
export function ClosedLine({
  "data-testid": testId,
  label,
  open,
  onOpenChange,
  children,
}: {
  "data-testid": string;
  label: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}) {
  return (
    <Collapsible
      open={open}
      onOpenChange={onOpenChange}
      className="group/line rounded-md border border-border"
      data-testid={testId}
    >
      <CollapsibleTrigger
        {...NAVIGATION_ONLY_PROPS}
        className="flex w-full items-start gap-2 rounded-md px-3 py-2 text-left text-xs leading-4 text-muted-foreground outline-none hover:bg-muted/40 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        <ChevronRight
          className="mt-px size-3.5 shrink-0 transition-transform group-data-[state=open]/line:rotate-90"
          aria-hidden
        />
        {label}
      </CollapsibleTrigger>
      <CollapsibleContent className="space-y-3 border-t border-border px-3 py-3 text-sm">
        {children}
      </CollapsibleContent>
    </Collapsible>
  );
}
