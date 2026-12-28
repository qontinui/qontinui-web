"use client";

import { useCallback, useState } from "react";
import {
  authorizeDeviceRedeem,
  revokeDeviceMachineCredential,
  type DeviceCredentialOverviewRow,
} from "@/lib/api/device_credentials";
import type {
  DevicePosture,
  RecordedAuthorization,
} from "./deviceCredentialPosture";

/** One device's credential requests: what is in flight and what came back. */
export interface CredentialAction {
  authorizing: boolean;
  revoking: boolean;
  authorized: RecordedAuthorization | null;
  error: string | null;
}

const IDLE: CredentialAction = {
  authorizing: false,
  revoking: false,
  authorized: null,
  error: null,
};

/**
 * Authenticate and Revoke for every listed device, keyed by device id.
 *
 * Held by the list rather than by the expanded panel, so collapsing a row
 * keeps its pending authorization and its last error.
 */
export function useDeviceCredentialActions(onChanged: () => void) {
  const [byId, setById] = useState<ReadonlyMap<string, CredentialAction>>(
    () => new Map()
  );
  const patch = useCallback(
    (id: string, change: Partial<CredentialAction>) =>
      setById((prev) =>
        new Map(prev).set(id, { ...IDLE, ...prev.get(id), ...change })
      ),
    []
  );

  const authenticate = async (
    id: string,
    overview: DeviceCredentialOverviewRow | undefined,
    kind: DevicePosture["credential"]["kind"]
  ) => {
    patch(id, { authorizing: true, error: null });
    try {
      const { expires_at } = await authorizeDeviceRedeem(id);
      patch(id, { authorized: { expires_at, overview, kind } });
      onChanged();
    } catch (err) {
      patch(id, {
        error:
          err instanceof Error
            ? err.message
            : "Failed to authorize the runner.",
      });
    } finally {
      patch(id, { authorizing: false });
    }
  };

  const revoke = async (id: string) => {
    patch(id, { revoking: true, error: null });
    try {
      await revokeDeviceMachineCredential(id);
      patch(id, { authorized: null });
      onChanged();
    } catch (err) {
      patch(id, {
        error:
          err instanceof Error
            ? err.message
            : "Failed to revoke the machine key.",
      });
    } finally {
      patch(id, { revoking: false });
    }
  };

  return {
    actionOf: (id: string): CredentialAction => byId.get(id) ?? IDLE,
    authenticate,
    revoke,
  };
}
