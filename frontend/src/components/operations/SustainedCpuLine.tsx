"use client";

/**
 * SustainedCpuLine — names each machine coord has an open sustained-CPU alert
 * for, since when, and whether an agent is on it (plan
 * `2027-01-01-devops-a-host-at-full-cpu-reads-headroom-ok-because-the-computer-model-and-alerts-skip-cpu-busy`
 * Phase 4; style guide §3.20).
 *
 * Mounted above every machine list on `/admin/coord/computers` and
 * `/admin/coord/devops`, so the machine does not have to be found in a list.
 * It owns its one poll (`useSustainedCpu`). Nothing renders when coord served no
 * such alert, which a coord that does not grade sustained CPU also gives: the
 * CPU cells show those machines. An unread, unusable or cut-short answer says
 * "unknown".
 */

import { useMemo } from "react";
import { absoluteTime, rowAccentClass } from "@/components/console";
import {
  Provenance,
  useMachineAliaser,
  usePresentationMode,
} from "@/components/presentation";
import {
  clockTime,
  onePerMachine,
  readSustainedCpu,
  sustainedCpuText,
  type SustainedCpuEntry,
} from "./sustainedCpu";
import { useSustainedCpu } from "./useSustainedCpu";

export const SUSTAINED_CPU_SOURCE = "coord resource alerts";

/** One device of the page's own machine list. */
export interface SustainedCpuDevice {
  deviceId: string;
  /** What makes two devices one machine: a computer's id, or the device's own. */
  machineKey: string;
  name: string | null;
}

function entryTitle(e: SustainedCpuEntry): string {
  return [
    e.openedAt === null ? null : `Alert opened ${absoluteTime(e.openedAt)}.`,
    "Who is on it covers every open resource alert on this machine, not its CPU alone.",
  ]
    .filter(Boolean)
    .join(" ");
}

export function SustainedCpuLine({
  devices,
  nowMs,
  tenantId,
}: {
  devices: readonly SustainedCpuDevice[];
  /** The page's clock. */
  nowMs: number;
  /** The project the page acts in; `null` when it does not know. */
  tenantId: string | null;
}) {
  const { body, error, fetchedAtMs, servedAtMs } = useSustainedCpu();
  const { presenting } = usePresentationMode();
  const aliasMachine = useMachineAliaser();
  const byDevice = useMemo(
    () => new Map(devices.map((d) => [d.deviceId, d])),
    [devices]
  );
  const { entries, unreadable, incomplete } = useMemo(() => {
    const reading = readSustainedCpu(body, servedAtMs, tenantId);
    const machineOf = (id: string) => byDevice.get(id)?.machineKey ?? id;
    const unread = reading.unreadable.map((id, i) =>
      id === null ? `unnamed:${i}` : `m:${machineOf(id)}`
    );
    return {
      entries: onePerMachine(reading.entries, machineOf),
      unreadable: new Set(unread).size,
      incomplete: reading.incomplete,
    };
  }, [body, servedAtMs, tenantId, byDevice]);

  const pending = fetchedAtMs === null && error === null;
  const unknownFor =
    error !== null
      ? ""
      : incomplete
        ? " for some machines"
        : unreadable > 0
          ? ` for ${unreadable} ${unreadable === 1 ? "machine" : "machines"}`
          : null;
  if (!pending && unknownFor === null && entries.length === 0) return null;

  // Which day "today" is: the server's time plus what has passed here since.
  const today =
    servedAtMs === null || fetchedAtMs === null
      ? nowMs
      : servedAtMs + Math.max(0, nowMs - fetchedAtMs);

  // Only reached with a good read behind it: entries come from no other.
  const lastGoodRead =
    error !== null && fetchedAtMs !== null && entries.length > 0
      ? `At the last good read, ${clockTime(new Date(servedAtMs ?? fetchedAtMs).toISOString(), today)}:`
      : null;
  const line = `px-3 py-1.5 text-sm rounded-md border border-border bg-card/30 ${rowAccentClass({ attention: "waiting" })}`;

  return (
    <section
      className="flex flex-col gap-1"
      aria-label="Machines at full CPU"
      data-testid="sustained-cpu"
      data-ui-bridge-id="operations.sustained-cpu"
    >
      <Provenance source={SUSTAINED_CPU_SOURCE} asOf={fetchedAtMs} />
      {pending && (
        <p
          className="text-xs text-muted-foreground m-0"
          data-testid="sustained-cpu-pending"
        >
          Machines at full CPU: not read yet
        </p>
      )}
      {unknownFor !== null && (
        <p
          className={`m-0 ${line}`}
          data-testid="sustained-cpu-unknown"
          // The failure's own words can name a machine or a URL.
          title={presenting ? undefined : (error ?? undefined)}
        >
          Machines at full CPU: unknown{unknownFor}
        </p>
      )}
      {lastGoodRead !== null && (
        <p
          className="text-xs text-muted-foreground m-0"
          data-testid="sustained-cpu-last-read"
        >
          {lastGoodRead}
        </p>
      )}
      {entries.length > 0 && (
        <ul className="space-y-1 m-0 p-0 list-none">
          {entries.map((e, i) => {
            const known =
              e.deviceId === null ? undefined : byDevice.get(e.deviceId);
            const name = aliasMachine(
              { deviceId: e.deviceId, hostname: known?.name ?? null },
              known?.name ??
                (e.deviceId === null
                  ? "A machine coord did not name"
                  : `Machine ${e.deviceId.slice(0, 8)}`)
            );
            return (
              <li
                key={e.deviceId ?? `unnamed-${i}`}
                className={line}
                data-testid="sustained-cpu-machine"
                data-state={e.state}
                data-handling={e.handling}
                title={entryTitle(e)}
              >
                <span className="font-medium">{name}</span>:{" "}
                {sustainedCpuText(e, today)}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
