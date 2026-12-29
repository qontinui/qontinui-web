/**
 * How one volume is graded for display: its bytes, its inodes, and the worse of
 * the two.
 *
 * Plan `2026-12-22-devops-inode-exhaustion-on-a-temp-mount-is-invisible-to-fleet-telemetry`
 * Phase 4. A filesystem can run out of inodes while most of its bytes are free;
 * no file can then be created on it, and a row coloured by free bytes alone
 * reads green.
 *
 * Coord grades inodes, and grades the bytes of temp mounts and small disks. This
 * module maps those grades to severities and words; it applies no threshold to
 * them.
 */

import type { VolumeReading } from "./types";
import { volumeSeverity, type VolumeSeverity } from "./utils";

/** Whether coord marked this row as a mount holding a temp directory. */
export function isTempVolume(v: VolumeReading): boolean {
  return v.purpose === "temp";
}

/**
 * Whether coord classed this as a small disk: one too small to hold the disk
 * floor, such as an EFI partition, and not known to be read-only. Coord holds
 * it to a bar scaled to its size, or leaves it undecided (`read_only_unknown`).
 * A read-only volume is not matched, whatever its size.
 */
export function isSmallDisk(v: VolumeReading): boolean {
  return (
    !isTempVolume(v) &&
    (v.danger_bar === "scaled_floor" || v.danger_bar === "read_only_unknown")
  );
}

/**
 * Severity of a volume's free bytes, or `null` when it is unknown.
 *
 * The fixed 100 / 25 GiB bands are for full-size disks. A temp mount or a small
 * disk can be smaller than 25 GiB in total, so those bands would show an empty
 * one as critical; it takes coord's verdict (`projected_danger`) instead. A
 * read-only volume is never low on space, because nothing can write to it,
 * however little is free (often 0 on a mounted image).
 */
export function volumeByteSeverity(v: VolumeReading): VolumeSeverity | null {
  if (!Number.isFinite(v.free_bytes)) return null;
  if (v.read_only === true) return "ok";
  if (!isTempVolume(v) && !isSmallDisk(v)) return volumeSeverity(v.free_bytes);
  if (v.projected_danger === true) return "critical";
  if (v.projected_danger === false) return "ok";
  return null;
}

/** Severity of coord's inode grade, or `null` when it is unknown. */
export function volumeInodeSeverity(v: VolumeReading): VolumeSeverity | null {
  switch (v.inode_grade) {
    case "breach":
      return "critical";
    case "warn":
      return "warn";
    case "ok":
      return "ok";
    default:
      return null;
  }
}

export interface VolumeGrade {
  bytes: VolumeSeverity | null;
  inodes: VolumeSeverity | null;
  /**
   * The worse of the two. When neither is low this is the byte severity, so
   * healthy inodes never turn an unread disk green.
   */
  worst: VolumeSeverity | null;
  /** Which resource is low, or `null` when none is known to be. */
  lowOn: string | null;
}

export function gradeVolume(v: VolumeReading): VolumeGrade {
  const bytes = volumeByteSeverity(v);
  const inodes = volumeInodeSeverity(v);
  const isLow = (s: VolumeSeverity | null) => s === "warn" || s === "critical";
  const low = [
    ...(isLow(bytes) ? ["space"] : []),
    ...(isLow(inodes) ? ["inodes"] : []),
  ];
  const worst =
    bytes === "critical" || inodes === "critical"
      ? "critical"
      : low.length > 0
        ? "warn"
        : bytes;
  return {
    bytes,
    inodes,
    worst,
    lowOn: low.length > 0 ? `Low on ${low.join(" and ")}` : null,
  };
}

/** The runner's reason codes (`fs_capacity.rs`, `temp_volumes.rs`) in words. */
const INODES_UNKNOWN_TEXT: Record<string, string> = {
  statvfs_unavailable_on_this_platform: "not measured on this operating system",
  inode_limit_not_reported: "this filesystem reports no inode limit",
  statvfs_call_failed: "the runner could not read this mount",
  mount_unresolved: "the runner could not tell which mount holds this path",
};

/**
 * The inode line of a volume row. An unknown reading says so with its reason.
 * `withReason: false` drops the reason, which is text a runner wrote.
 */
export function inodeText(v: VolumeReading, withReason = true): string {
  if (volumeInodeSeverity(v) === null) {
    if (!withReason) return "Inodes unknown";
    const reason = v.inodes_unknown_reason;
    return `Inodes unknown: ${
      reason ? (INODES_UNKNOWN_TEXT[reason] ?? reason) : "no reading was sent"
    }`;
  }
  const count = (n: number) => n.toLocaleString("en-US");
  const used =
    v.inodes_pct_used == null
      ? "percentage used unknown"
      : `${v.inodes_pct_used}% used`;
  return v.inodes_free == null || v.inodes_total == null
    ? `Inodes ${used}`
    : `Inodes ${used} (${count(v.inodes_free)} of ${count(v.inodes_total)} free)`;
}

/** Bar fill for a severity; an unknown one is muted, never green. */
export function severityBarClass(severity: VolumeSeverity | null): string {
  switch (severity) {
    case "critical":
      return "bg-red-500";
    case "warn":
      return "bg-amber-500";
    case "ok":
      return "bg-green-500";
    default:
      return "bg-muted-foreground/40";
  }
}

/** Text colour for a severity; an unknown one is muted. */
export function severityTextClass(severity: VolumeSeverity | null): string {
  switch (severity) {
    case "critical":
      return "text-red-500";
    case "warn":
      return "text-amber-600 dark:text-amber-500";
    case "ok":
      return "text-foreground";
    default:
      return "text-muted-foreground";
  }
}
