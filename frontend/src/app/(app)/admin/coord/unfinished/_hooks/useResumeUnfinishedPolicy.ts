"use client";

import { useCallback, useRef, useState } from "react";
import { toast } from "sonner";
import { COORD_DASHBOARD_POLL_OPTIONS } from "@/components/operations/coordPollError";
import { useSingleFlightPoll } from "@/components/operations/useSingleFlightPoll";
import {
  fetchResumeUnfinishedPolicy,
  patchResumeUnfinishedPolicy,
  type ResumeUnfinishedView,
} from "@/lib/api/operations/unfinished";

/** As often as the closed sessions, which say whether they are resumed. */
export const RESUME_POLICY_POLL_MS = 60_000;

function message(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback;
}

/**
 * The tenant's `resume_unfinished_enabled` flag, read again every minute:
 * somebody else can switch it while this page is open.
 *
 * Same honesty properties as `useTenantFleetPolicyDial`: what is shown comes
 * from a READ (the GET or coord's post-write re-read), never the value we
 * asked for; a failed read keeps the last confirmed value and never resolves
 * to ON; a read begun before a landed write is discarded.
 */
export function useResumeUnfinishedPolicy() {
  const [policy, setPolicy] = useState<ResumeUnfinishedView | null>(null);
  /** True until the first read has ended. */
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [readbackError, setReadbackError] = useState<string | null>(null);
  const writeGeneration = useRef(0);

  const poll = useCallback(async (isCurrent: () => boolean) => {
    const generation = writeGeneration.current;
    const counts = () => isCurrent() && generation === writeGeneration.current;
    try {
      const view = await fetchResumeUnfinishedPolicy(
        COORD_DASHBOARD_POLL_OPTIONS
      );
      if (!counts()) return;
      setPolicy(view);
      setError(null);
      setReadbackError(null);
    } catch (err) {
      if (!counts()) return;
      setError(message(err, "Failed to read the automatic-resume setting"));
    } finally {
      if (counts()) setLoading(false);
    }
  }, []);
  const { refresh } = useSingleFlightPoll(poll, RESUME_POLICY_POLL_MS);

  const supersedeReads = useCallback(() => {
    writeGeneration.current += 1;
    setLoading(false);
  }, []);

  const setEnabled = useCallback(
    async (enabled: boolean): Promise<boolean> => {
      try {
        setSaving(true);
        const result = await patchResumeUnfinishedPolicy(enabled);
        supersedeReads();
        if (result.effective) {
          setPolicy(result.effective);
          setError(null);
          setReadbackError(null);
          if (result.effective.resume_unfinished_enabled === enabled) {
            toast.success(
              `Automatic resume is now ${enabled ? "on" : "off"} for this tenant.`
            );
          } else {
            toast.warning(
              `Wrote ${enabled ? "on" : "off"}, but coord reads it back as ` +
                `${String(result.effective.resume_unfinished_enabled)}.`
            );
          }
        } else {
          setReadbackError(result.readback_error ?? "read-back missing");
          toast.warning(
            "The write went through, but coord did not return what it now enforces — refresh to check."
          );
        }
        return true;
      } catch (err) {
        const text = message(
          err,
          "Failed to write the automatic-resume setting"
        );
        // 504 = coord's answer was lost in transit: it may have committed.
        if (/ failed: 504\b/.test(text)) {
          supersedeReads();
          setReadbackError(
            "coord's answer was lost in transit, so whether it applied is unknown"
          );
          toast.warning(
            "The write may or may not have been applied — refresh to check."
          );
          return false;
        }
        toast.error(text);
        return false;
      } finally {
        setSaving(false);
      }
    },
    [supersedeReads]
  );

  return {
    policy,
    loading,
    saving,
    error,
    readbackError,
    refresh,
    setEnabled,
  };
}
