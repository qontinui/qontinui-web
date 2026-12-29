"use client";

import { useCallback, useEffect, useState } from "react";

import {
  LATEST_RUNNER_RELEASE,
  type RunnerRelease,
  type RunnerReleaseAsset,
} from "@/lib/runner-release";

import { useRefusedReason, useVisitor } from "./visitor";

export interface RunnerReleaseLookup {
  /** The backend's answer; null while it is awaited and when it never came. */
  release: RunnerRelease | null;
  loading: boolean;
  /** The installer to offer this visitor, if there is one. */
  offered: RunnerReleaseAsset | null;
  /** Why the visitor's last download was refused, until it is cleared. */
  refused: string | null;
  clearRefused: () => void;
  /** Look again, and forget the refusal. */
  retry: () => void;
}

export function useRunnerRelease(): RunnerReleaseLookup {
  const [release, setRelease] = useState<RunnerRelease | null>(null);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const { platform } = useVisitor();
  const [refused, clearRefused] = useRefusedReason();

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
    clearRefused();
    setLoading(true);
    setAttempt((n) => n + 1);
  }, [clearRefused]);

  // After "asset_changed" the answer is older than the refusal: the file it
  // names is gone.
  const offered =
    !loading && release?.available && refused !== "asset_changed"
      ? (release.assets?.find((a) => a.platform === platform) ??
        release.assets?.[0] ??
        null)
      : null;

  return { release, loading, offered, refused, clearRefused, retry };
}
