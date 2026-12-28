import { cn } from "@/lib/utils";
import { presentStatus } from "../_lib/status-presentation";
import { partName } from "../_lib/twin-aspects";
import type { ResolvedSubspace } from "../_lib/types";

/**
 * A sub-space as one short line: its status dot, its full name and its status
 * word. The Twin map's parts, the "All parts" index and the matrix's "Not
 * responding" line all show a row this way, so one row reads the same in each.
 *
 * The caller's button is the flex row the two halves sit in. The name wraps
 * when it must and is never shortened: it is what identifies the row.
 */
export function SubspaceNameStatus({
  row,
  detail,
}: {
  row: ResolvedSubspace;
  /** More about the row, after its status word (the Twin map's plan count). */
  detail?: string;
}) {
  const style = presentStatus(row);
  return (
    <>
      <span className="flex min-w-0 items-center gap-2">
        <span
          aria-hidden
          className={cn("size-2 shrink-0 rounded-full", style.dot)}
        />
        <span className="min-w-0 break-words capitalize">
          {partName(row.id)}
        </span>
      </span>{" "}
      <span className="shrink-0 text-xs text-muted-foreground">
        {style.label}
        {detail}
      </span>
    </>
  );
}
