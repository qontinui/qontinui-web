"use client";

/**
 * The "Can I trust 'done'?" section of the Summary's side column: the two
 * reads (`useVerificationMetrics`) folded into `TrustPanel`'s model.
 */

import { useMemo } from "react";
import { useVerificationMetrics } from "@/components/admin/coord/useVerificationMetrics";
import {
  deriveTrustView,
  deriveVerifierAgreement,
  refutedUnitsInWindow,
} from "@/components/admin/coord/verificationMetrics";
import { useOverviewPin } from "@/components/overview/view-context";
import { TrustPanel, type RefutedList } from "./TrustPanel";

export function TrustTile({
  tenantId,
  hold,
  tenantError = null,
}: {
  tenantId: string | null;
  hold: boolean;
  /** The project list failed: render "could not look", not a skeleton. */
  tenantError?: string | null;
}) {
  const pin = useOverviewPin();
  const { read, refuted, lastGood } = useVerificationMetrics(
    tenantId,
    hold,
    undefined,
    tenantError,
    pin
  );
  const view = useMemo(() => deriveTrustView(read, lastGood), [read, lastGood]);
  const agreement = useMemo(
    () => deriveVerifierAgreement(read, "tile"),
    [read]
  );

  const windowFrom =
    view.state === "populated" || view.state === "no_verifications"
      ? view.windowFrom
      : null;
  const list: RefutedList = useMemo(() => {
    if (refuted.status !== "ok") return refuted;
    return {
      status: "ok",
      units: windowFrom
        ? refutedUnitsInWindow(refuted.findings, windowFrom)
        : [],
      truncated: refuted.truncated,
    };
  }, [refuted, windowFrom]);

  return (
    <section
      aria-labelledby="overview-trust-heading"
      aria-busy={view.state === "loading"}
      className="mt-12"
    >
      <h2
        id="overview-trust-heading"
        className="mb-5 font-[family-name:var(--font-overview-serif)] text-[1.625rem] leading-snug text-foreground"
      >
        Can I trust &lsquo;done&rsquo;?
      </h2>
      <TrustPanel view={view} refuted={list} agreement={agreement} />
    </section>
  );
}
