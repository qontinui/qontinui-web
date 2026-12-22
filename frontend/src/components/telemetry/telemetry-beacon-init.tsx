"use client";

/**
 * TelemetryBeaconInit — mounts the Ξ_ClientTelemetry beacon once on the client.
 *
 * Plans: 2026-05-31-twin-client-telemetry-layer (§3, §3.6) and
 * 2026-12-07-the-client-telemetry-beacon-reports-to-qontinui-web-not-sentry.
 *
 * A pure NO-OP unless ``NEXT_PUBLIC_TELEMETRY_BEACON_ENABLED === "1"``, the
 * operator's kill switch: with it off nothing is installed, observed or sent.
 * What is sent, where, and what opts a browser out are in the ``beacon.ts``
 * header.
 *
 * Mounted as a sibling of ``DevDebugInit`` / ``SpecCiInit`` in the root layout.
 */

import { useReportWebVitals } from "next/web-vitals";
import { useEffect } from "react";

import { installBeacon, isBeaconEnabled } from "@/lib/telemetry/beacon";
import { reportWebVital } from "@/lib/telemetry/page-signals";

export function TelemetryBeaconInit() {
  useEffect(() => {
    // installBeacon() is internally gated (flag + opt-out + SSR guard) and
    // idempotent. When disabled it returns immediately without side effects.
    installBeacon();
    // Intentionally NOT uninstalling on unmount: the root layout mounts once
    // for the app's lifetime, and the beacon must survive route changes to keep
    // observing. (uninstallBeacon is for the opt-out control and for tests.)
  }, []);

  return isBeaconEnabled() ? <WebVitals /> : null;
}

/** Its own component because a hook cannot be behind the kill switch. */
function WebVitals() {
  useReportWebVitals(reportWebVital);
  return null;
}
