import { useCallback, useEffect, useRef, useState } from "react";
import {
  useRunnerApi,
  runnerFailureMessage,
  type RunnerApi,
} from "@/lib/runner-api";
import { toast } from "sonner";

interface DocumentRead<T> {
  /** The API of the runner this read was made from. */
  source: RunnerApi;
  /** null while the read is in flight and after it failed. */
  document: T | null;
  /** null while the read is in flight and after it succeeded. */
  error: string | null;
}

/**
 * One document of the selected runner, with the page's edits on top.
 *
 * `document` is null unless a load from the runner selected NOW succeeded, so a
 * page that saves `document` can only send back what that runner served.
 * Starting a load clears it, and only the last load started counts.
 *
 * `load` must keep its identity between renders (define it at module level).
 * Without a `failureMessage` a failed load shows no toast.
 */
export function useRunnerDocument<T extends object>(
  load: (api: RunnerApi) => Promise<T>,
  isOffline: boolean,
  failureMessage?: string
) {
  const runnerApi = useRunnerApi();
  const [read, setRead] = useState<DocumentRead<T> | null>(null);
  const requestSeq = useRef(0);

  const reload = useCallback(async () => {
    const token = ++requestSeq.current;
    setRead({ source: runnerApi, document: null, error: null });
    try {
      const document = await load(runnerApi);
      if (token !== requestSeq.current) return;
      setRead({ source: runnerApi, document, error: null });
    } catch (err) {
      if (token !== requestSeq.current) return;
      const error = runnerFailureMessage(err, failureMessage ?? "Not loaded");
      setRead({ source: runnerApi, document: null, error });
      if (failureMessage !== undefined) toast.error(error);
    }
  }, [runnerApi, load, failureMessage]);

  useEffect(() => {
    if (isOffline) return;
    void reload();
    const seq = requestSeq;
    return () => {
      // An answer still on its way belongs to the runner just left.
      seq.current++;
    };
  }, [isOffline, reload]);

  // Compared during render, so another runner's document is already gone in
  // the render that changes the runner, before any effect has run.
  const current = read?.source === runnerApi ? read : null;
  const document = current?.document ?? null;
  const error = current?.error ?? null;

  /** Lay edits over the loaded document; without one there is nothing to edit. */
  const edit = useCallback((change: (document: T) => T) => {
    setRead((prev) =>
      prev?.document ? { ...prev, document: change(prev.document) } : prev
    );
  }, []);

  return {
    runnerApi,
    document,
    error,
    loading: !isOffline && document === null && error === null,
    edit,
    reload,
  };
}
