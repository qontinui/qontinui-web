"use client";

import { Download } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useExportTestRun } from "@/hooks/useTesting";
import { cn } from "@/lib/utils";

interface ExportRunButtonProps {
  runId: string;
  /**
   * For the row of a list: which run it is, as "Order import, 28 Dec 22:10".
   * The button then is the picture alone, and this is in its name.
   */
  runLabel?: string;
}

/**
 * Saves the whole run as a JSON file. The hook reports a failure in a toast.
 */
export function ExportRunButton({ runId, runLabel }: ExportRunButtonProps) {
  const exportTestRun = useExportTestRun();
  const iconOnly = runLabel !== undefined;
  const label = exportTestRun.isPending ? "Exporting…" : "Export";

  return (
    // The row of a list opens its run on a click.
    <span className="inline-flex" onClick={(e) => e.stopPropagation()}>
      <Button
        variant={iconOnly ? "ghost" : "outline"}
        size="sm"
        className={cn(
          "aria-disabled:cursor-default aria-disabled:opacity-50",
          iconOnly && "hover:text-brand-primary"
        )}
        aria-label={iconOnly ? `${label} ${runLabel}` : undefined}
        // Not `disabled`: the browser would take the focus away.
        aria-disabled={exportTestRun.isPending}
        onClick={() => {
          if (!exportTestRun.isPending)
            exportTestRun.mutate({ id: runId, format: "json" });
        }}
      >
        <Download className={iconOnly ? "w-4 h-4" : "w-4 h-4 mr-2"} />
        {!iconOnly && label}
      </Button>
    </span>
  );
}
