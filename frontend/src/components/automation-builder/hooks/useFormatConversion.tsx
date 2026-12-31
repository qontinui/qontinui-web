/**
 * useFormatConversion Hook
 *
 * Manages format conversion dialog state and handles switching view modes
 * between sequential and graph visualization.
 */

import { useState, useCallback, useRef } from "react";
import type { LibraryItem, BuilderMode } from "../types";
import { FormatConversionDialog } from "@/components/format-conversion-dialog";
import { toast } from "sonner";
import { useAutomation } from "@/contexts/automation-context";
import { useOpenItem } from "@/hooks/automation/use-open-item";
import { createLogger } from "@/lib/logger";

const log = createLogger("useFormatConversion");

interface UseFormatConversionOptions {
  onModeChange?: (mode: BuilderMode) => void;
}

export function useFormatConversion(options?: UseFormatConversionOptions) {
  const { workflows, updateWorkflow } = useAutomation();
  const [conversionItem, setConversionItem] = useOpenItem(
    workflows,
    ({ name }) => `The workflow "${name}"`,
    () => setDialogOpen(false)
  );
  const [dialogOpen, setDialogOpen] = useState(false);
  const clearTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  /**
   * Open conversion dialog for an item
   */
  const openConversion = useCallback(
    (item: LibraryItem) => {
      log.debug("Opening conversion dialog for:", item.name);
      clearTimeout(clearTimer.current);
      setConversionItem(item);
      setDialogOpen(true);
    },
    [setConversionItem]
  );

  /**
   * Close conversion dialog
   */
  const closeConversion = useCallback(() => {
    setDialogOpen(false);
    // Delay clearing item to allow dialog exit animation
    clearTimeout(clearTimer.current);
    clearTimer.current = setTimeout(() => setConversionItem(null), 300);
  }, [setConversionItem]);

  /**
   * Handle successful view mode switch
   */
  const handleConversionComplete = useCallback(
    (converted: LibraryItem) => {
      log.debug("Conversion complete, updating workflow:", converted.name);

      // Update the workflow with new viewMode
      updateWorkflow(converted);

      const viewMode = converted.metadata?.viewMode || "sequential";
      const viewLabel = viewMode === "sequential" ? "Sequential" : "Graph";

      // Switch the builder mode to match the new viewMode
      if (options?.onModeChange) {
        log.debug("Switching builder mode to:", viewMode);
        options.onModeChange(viewMode);
      }

      toast.success(`Switched to ${viewLabel} view`, {
        description: `"${converted.name}" will now open in ${viewLabel.toLowerCase()} mode.`,
      });

      closeConversion();
    },
    [updateWorkflow, closeConversion, options]
  );

  /**
   * Render the conversion dialog
   */
  const ConversionDialog = useCallback(() => {
    return (
      <FormatConversionDialog
        open={dialogOpen}
        onOpenChange={(open) => {
          if (!open) closeConversion();
        }}
        item={conversionItem}
        onConvert={handleConversionComplete}
      />
    );
  }, [dialogOpen, conversionItem, handleConversionComplete, closeConversion]);

  return {
    openConversion,
    closeConversion,
    ConversionDialog,
    isConverting: dialogOpen,
    conversionItem,
  };
}
