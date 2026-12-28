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
 * Mounted as a sibling of ``DevDebugInit`` / ``SpecCiInit`` in the root layout,
 * outside the app's error boundary, so it brings one of its own.
 */

import {
  useParams,
  usePathname,
  useSelectedLayoutSegments,
} from "next/navigation";
import { useReportWebVitals } from "next/web-vitals";
import { useEffect, useLayoutEffect } from "react";

import { ErrorBoundary } from "@/components/error-boundary";
import {
  installBeacon,
  isBeaconEnabled,
  setPage,
} from "@/lib/telemetry/beacon";
import { reportWebVital } from "@/lib/telemetry/page-signals";

/**
 * What Next calls the page it shows for an address that matches none. Such an
 * address has no parameters, so nothing says which parts of it are names.
 */
const NOT_FOUND = "/_not-found";

export function TelemetryBeaconInit() {
  const pathname = usePathname();
  const params = useParams();
  const unmatched = useSelectedLayoutSegments()?.[0] === NOT_FOUND;
  const page = unmatched ? NOT_FOUND : pathname;
  // A layout effect runs before every ordinary one, so the page is known before
  // anything installs the beacon: the effect below, or the opt-out control. It
  // stays outside the boundary: React removes what is inside once that throws,
  // but the beacon goes on reporting, and its reports name the page.
  useLayoutEffect(() => setPage(page, params), [page, params]);

  // Without the boundary, an error in here would replace the whole page with
  // Next's error message. And `fallback={null}` would not do: the boundary takes
  // that for no fallback, and shows its error card.
  return (
    <ErrorBoundary fallback={<></>}>
      <Beacon />
    </ErrorBoundary>
  );
}

/** Installs the beacon, and observes the page's web vitals. */
function Beacon() {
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
