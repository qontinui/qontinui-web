import { useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";

import { useFocusOnChange } from "@/hooks/use-focus-on-change";
import { useQueryRead } from "@/hooks/use-query-read";
import { useIntegrationTestingService } from "@/services/integration-testing";
import type { IntegrationTestResponse } from "@/types/integration-testing";

export type ViewMode = "list" | "detail" | "visual";

/**
 * The integration test that a page shows in place of its list: the run of the
 * address (`?run=`), or a test that has just been run there.
 */
export function useOpenedIntegrationTest() {
  const service = useIntegrationTestingService();
  const runId = useSearchParams()?.get("run") ?? null;
  const [isVisual, setIsVisual] = useState(false);
  // It belongs to the address it was run at, and goes with it.
  const [justRun, setJustRun] = useState<{
    at: string | null;
    result: IntegrationTestResponse;
  } | null>(null);

  const query = useQuery({
    queryKey: ["testing", "integration-test", runId],
    queryFn: () => service.getIntegrationTestResult(runId!),
    enabled: runId !== null,
    networkMode: "always", // Without a connection it fails instead of waiting
  });
  const read = useQueryRead(query, runId ?? "");

  const selectedRun =
    (justRun?.at === runId ? justRun.result : undefined) ?? read.data ?? null;
  const viewMode: ViewMode =
    selectedRun === null ? "list" : isVisual ? "visual" : "detail";

  const isOpening = runId !== null && selectedRun === null && read.isLoading;
  const isUnreadable = runId !== null && selectedRun === null && !isOpening;

  const listHeadingRef = useRef<HTMLHeadingElement>(null);
  const resultHeadingRef = useRef<HTMLHeadingElement & HTMLDivElement>(null);
  useFocusOnChange(
    isOpening ? null : isUnreadable ? "list with a failure" : viewMode,
    () => resultHeadingRef.current ?? listHeadingRef.current
  );

  return {
    /** The page gives these to its list and to its result: they take the focus. */
    listHeadingRef,
    resultHeadingRef,
    /** The run of the address. */
    runId,
    /** Its read. */
    read,
    isOpening,
    selectedRun,
    viewMode,
    showResult: (result: IntegrationTestResponse) => {
      setJustRun({ at: runId, result });
      setIsVisual(false);
    },
    closeResult: () => {
      setJustRun(null);
      setIsVisual(false);
    },
    toggleViewMode: () => setIsVisual(!isVisual),
  };
}
