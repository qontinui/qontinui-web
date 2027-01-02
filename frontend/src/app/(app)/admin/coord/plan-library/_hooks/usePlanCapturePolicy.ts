"use client";

import { PLAN_CAPTURE_DOMAIN, type PlanCaptureLevel } from "../types";
import { useTenantFleetPolicyDial } from "../../_shared/useTenantFleetPolicyDial";
import type { SendTimePinOptions } from "../../_shared/useSendTimePin";

/**
 * The `plan_capture` fleet-policy toggle (`off` | `record`).
 *
 * A binding of the shared tenant-band dial; the read-back honesty properties
 * live — and are documented — in `useTenantFleetPolicyDial`.
 */
export function usePlanCapturePolicy(options?: SendTimePinOptions) {
  return useTenantFleetPolicyDial<PlanCaptureLevel>(
    PLAN_CAPTURE_DOMAIN,
    "plan capture",
    "devices resolve",
    options
  );
}
