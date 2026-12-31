import { useRef, useState } from "react";

import { useFocusOnChange } from "@/hooks/use-focus-on-change";
import type { IntegrationTestResponse } from "@/types/integration-testing";

export type ViewMode = "list" | "detail" | "visual";

/**
 * The result of a test that has just been run, which a page shows in place of
 * its list of runs. Only the runner's answer holds it: a recorded run has a
 * page of its own.
 */
export function useTestJustRun() {
  const [result, setResult] = useState<IntegrationTestResponse | null>(null);
  const [isVisual, setIsVisual] = useState(false);
  const viewMode: ViewMode =
    result === null ? "list" : isVisual ? "visual" : "detail";

  const listHeadingRef = useRef<HTMLHeadingElement>(null);
  const resultHeadingRef = useRef<HTMLHeadingElement & HTMLDivElement>(null);
  useFocusOnChange(
    viewMode,
    () => resultHeadingRef.current ?? listHeadingRef.current
  );

  const show = (next: IntegrationTestResponse | null) => {
    setResult(next);
    setIsVisual(false);
  };
  return {
    /** The page gives these to its list and to its result: they take the focus. */
    listHeadingRef,
    resultHeadingRef,
    result,
    viewMode,
    showResult: show,
    closeResult: () => show(null),
    toggleViewMode: () => setIsVisual(!isVisual),
  };
}
