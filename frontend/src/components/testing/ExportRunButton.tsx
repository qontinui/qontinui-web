"use client";

import { Download } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useExportTestRun } from "@/hooks/useTesting";

interface ExportRunButtonProps {
  runId: string;
  /** The picture alone, for the row of a list. */
  iconOnly?: boolean;
}

/**
 * Saves the whole run as a JSON file. The hook reports a failure in a toast.
 */
export function ExportRunButton({
  runId,
  iconOnly = false,
}: ExportRunButtonProps) {
  const exportTestRun = useExportTestRun();
  const label = exportTestRun.isPending ? "Exporting…" : "Export";

  return (
    // The row of a list opens its run on a click. The clicks end here and not
    // in the button, because a button that is off lets them through.
    <span className="inline-flex" onClick={(e) => e.stopPropagation()}>
      <Button
        variant={iconOnly ? "ghost" : "outline"}
        size="sm"
        className={iconOnly ? "hover:text-brand-primary" : undefined}
        aria-label={iconOnly ? label : undefined}
        disabled={exportTestRun.isPending}
        onClick={() => exportTestRun.mutate({ id: runId, format: "json" })}
      >
        <Download className={iconOnly ? "w-4 h-4" : "w-4 h-4 mr-2"} />
        {!iconOnly && label}
      </Button>
    </span>
  );
}
