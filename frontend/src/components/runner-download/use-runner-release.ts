"use client";

import { useCallback, useEffect, useState } from "react";

import {
  LATEST_RUNNER_RELEASE,
  type RunnerRelease,
} from "@/lib/runner-release";

export interface RunnerReleaseLookup {
  /** The backend's answer; null while it is awaited and when it never came. */
  release: RunnerRelease | null;
  loading: boolean;
  retry: () => void;
}

export function useRunnerRelease(): RunnerReleaseLookup {
  const [release, setRelease] = useState<RunnerRelease | null>(null);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    fetch(LATEST_RUNNER_RELEASE)
      .then((answer) => {
        if (!answer.ok) throw new Error(`status ${answer.status}`);
        return answer.json();
      })
      .catch(() => null)
      .then((found: RunnerRelease | null) => {
        if (cancelled) return;
        setRelease(found);
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  const retry = useCallback(() => {
    setLoading(true);
    setAttempt((n) => n + 1);
  }, []);

  return { release, loading, retry };
}
