import { inodeText, severityTextClass, type VolumeGrade } from "./volumeGrade";
import type { VolumeReading } from "./types";

/**
 * What a volume is low on, and its inode use. Shared by the Dev Ops machine
 * card and the Disk section of `/settings/storage`.
 */
export function VolumeInodeLine({
  volume,
  grade,
  withReason = true,
}: {
  volume: VolumeReading;
  grade: VolumeGrade;
  /** `false` in presentation mode: the reason is text a runner wrote. */
  withReason?: boolean;
}) {
  return (
    <p className="text-[11px] text-muted-foreground" data-volume-inodes>
      {grade.lowOn && (
        <span className={`font-semibold ${severityTextClass(grade.worst)}`}>
          {grade.lowOn}
          {" · "}
        </span>
      )}
      <span
        className={
          grade.inodes === "warn" || grade.inodes === "critical"
            ? severityTextClass(grade.inodes)
            : undefined
        }
      >
        {inodeText(volume, withReason)}
      </span>
    </p>
  );
}
