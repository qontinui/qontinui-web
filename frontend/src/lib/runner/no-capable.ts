/**
 * The words for coord's `no_capable_device` counts — pure, so the resolve
 * door's surfaces and the spawn modal share ONE wording without either
 * importing the other's transport.
 *
 * Coord attaches the same two counts to `no_capable_device` on both doors
 * (`POST /coord/devices/resolve` and the 409 from `POST /agents/spawn`):
 *
 *   - `unprobed_online_devices` — online machines that have not yet run the
 *     credential probes while a `cred:` token is required. The machine is up
 *     and owes a probe, so — when a probe can change the answer — the advice
 *     is to retry, not to start a machine.
 *   - `stale_capable` — machines that advertise everything required but were
 *     last seen before coord's offline window, so it does not wait for them.
 *
 * Both are 0 from a coord that predates the fields, which reads as "none".
 */

/** A count coord sent: a whole number above 0, else 0. Absent (a coord that
 *  predates the field), null, a string, a fraction and a negative all read as
 *  "none" — coord sends a `usize`, so anything else is not a count. */
export function wireCount(v: unknown): number {
  return typeof v === "number" && Number.isInteger(v) && v > 0 ? v : 0;
}

/** What coord said about why no capable device exists. `missing` is the
 *  required tokens nobody coord would wait for holds. */
export interface NoCapableCounts {
  missing: readonly string[];
  staleCapable: number;
  unprobedOnlineDevices: number;
}

/** Whether waiting for credential probes COULD change the answer.
 *
 *  Coord counts every online machine without the probe marker whenever ANY
 *  `cred:` token is required, whatever else is missing — and a probe can add a
 *  `cred:*` token and nothing else. So an unprobed machine is worth waiting
 *  for only when every missing token is `cred:*`: for a requirement like
 *  `gpu cred:gh` the probes finish and the answer is the same, because no probe
 *  supplies a gpu. An empty `missing` counts too: every required token is held
 *  by some machine, so the answer can still change when an unprobed one reports.
 *
 *  This is NECESSARY, not SUFFICIENT. Coord counts across ALL online machines,
 *  not only ones that could hold the non-credential tokens (an unprobed Windows
 *  box is counted for `os:linux cred:gh`), so "may help" is the most a client
 *  can say; narrowing the count is coord's. Mirrored by `_probes_may_help` in
 *  `backend/app/services/workflow_dispatcher.py`. */
export function probesMayHelp(
  counts: Pick<NoCapableCounts, "missing" | "unprobedOnlineDevices">
): boolean {
  return (
    counts.unprobedOnlineDevices > 0 &&
    counts.missing.every((token) => token.startsWith("cred:"))
  );
}

/** The sentences that say WHY coord found no capable device. Empty when
 *  nothing coord counted explains it. `noun` is the surface's own word for a
 *  machine ("runner", "device").
 *
 *  The probes sentence appears only when the probes can help
 *  (`probesMayHelp`): saying "retry once they have" about a requirement a
 *  probe cannot meet would send the operator to wait for nothing. */
export function noCapableCountNotes(
  counts: NoCapableCounts,
  noun = "runner"
): string[] {
  const of = (n: number) => (n === 1 ? `1 ${noun}` : `${n} ${noun}s`);
  const notes: string[] = [];
  const unprobed = counts.unprobedOnlineDevices;
  if (probesMayHelp(counts)) {
    notes.push(
      `${of(unprobed)} online ${unprobed === 1 ? "has" : "have"} not yet run the credential probes this work needs; retry once ${unprobed === 1 ? "it has" : "they have"}.`
    );
  }
  const stale = counts.staleCapable;
  if (stale > 0) {
    notes.push(
      `${of(stale)} able to take this work ${stale === 1 ? "was" : "were"} last seen too long ago to wait for.`
    );
  }
  return notes;
}
