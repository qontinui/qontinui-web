"use client";

/**
 * Do the flow numbers move when the overlord changes? One line per overlord
 * version (every script, the `/next-move` brief and the runner build) that ran
 * in the window, from coord's `group_by=overlord_version` groups — the reason
 * the ledger records versions at all (the plan's "whether any of those numbers
 * moves when the overlord changes").
 */

import { GitCompare } from "lucide-react";
import { CollapsiblePanel } from "@/components/console";
import { NOT_KNOWN, counted } from "../../_lib/words";
import {
  CAPPED_READ_NOTE,
  countWords,
  durationWords,
  groupVersionWords,
  metricWords,
  percentWords,
  versionChanges,
  type Metric,
  type VersionGroup,
} from "../_lib/overlordFlowStatus";
import { PanelTitle } from "./PanelTitle";

const HEADS = [
  "version",
  "what changed",
  "rounds",
  "complete",
  "closed",
  "half of them within",
  "nine of ten within",
  "messages",
  "went on",
  "finished",
  "stayed the same",
  "could not be read, last round",
];

/**
 * A `0` needs passes that could have shown one: unchanged takes this many census
 * passes in a row, so fewer can only ever read zero. A count above zero is its
 * own proof. A zero whose census count did not arrive is unknown, not too few.
 */
function unchangedState(
  g: VersionGroup,
  minPasses: number | undefined
): "count" | "too-few" | "unknown" {
  if (g.unchanged !== 0) return "count";
  if (minPasses === undefined || g.censusPasses === undefined) return "unknown";
  return g.censusPasses >= minPasses ? "count" : "too-few";
}

/** What changed since the previous version, in words. */
function ChangedCell({
  groups,
  index,
}: {
  groups: VersionGroup[];
  index: number;
}) {
  const changed = versionChanges(groups, index);
  const words =
    changed === null
      ? groups[index]?.versions
        ? "the oldest here"
        : NOT_KNOWN
      : changed.join(", ") || "nothing";
  return (
    <td
      className="min-w-40 py-1 pr-3"
      data-testid="overlord-flow-versions-changed"
      title={
        changed?.length
          ? "Compared with the version before it. A part that only one of the two recorded may be the same."
          : undefined
      }
    >
      {words}
    </td>
  );
}

/** A number; where there is none, the reason stands in the title. */
function MetricCell({
  m,
  format,
  why,
}: {
  m: Metric;
  format: (n: number) => string;
  why: string;
}) {
  return (
    <td
      className="whitespace-nowrap py-1 pr-3 tabular-nums"
      title={m === null ? metricWords(m, format, why) : undefined}
    >
      {metricWords(m, format, null)}
    </td>
  );
}

function CountCell({
  n,
  cut,
}: {
  n: number | undefined;
  /** The count is of a list coord cut, or did not say it kept whole: a floor. */
  cut?: boolean;
}) {
  return (
    <td className="whitespace-nowrap py-1 pr-3 tabular-nums">
      {n === undefined ? NOT_KNOWN : countWords(n, cut === true)}
    </td>
  );
}

export function VersionComparisonPanel({
  groups,
  reading,
  capped,
  unchangedMinPasses,
}: {
  /** The threshold coord applied, which a version needs to show an unchanged row. */
  unchangedMinPasses: number | undefined;
  /** `null` = the groups have not been read, or could not be: unknown, not none. */
  groups: VersionGroup[] | null;
  /** No read has answered yet, so `groups === null` says nothing about coord. */
  reading: boolean;
  /** coord's `truncated`: the passes behind this table were themselves capped. */
  capped: boolean;
}) {
  return (
    <CollapsiblePanel
      title={<PanelTitle>By version of the overlord</PanelTitle>}
      titleAs="h2"
      icon={
        <GitCompare className="h-4 w-4 text-muted-foreground" aria-hidden />
      }
      summary={
        <span
          className="text-xs normal-case tracking-normal text-muted-foreground"
          data-testid="overlord-flow-versions-summary"
        >
          {reading
            ? "reading…"
            : groups === null
              ? NOT_KNOWN
              : counted(groups.length, "version", "versions")}
        </span>
      }
      storageKey="coord-overlord-flow-versions-open"
      data-testid="overlord-flow-versions"
    >
      {reading ? (
        <p
          className="text-sm text-muted-foreground m-0"
          data-testid="overlord-flow-versions-reading"
        >
          Reading the records…
        </p>
      ) : groups === null ? (
        <p
          className="text-sm text-muted-foreground italic m-0"
          data-testid="overlord-flow-versions-unknown"
        >
          Not known: the numbers of each version could not be read.
        </p>
      ) : groups.length === 0 ? (
        <p
          className="text-sm text-muted-foreground italic m-0"
          data-testid="overlord-flow-versions-empty"
        >
          No round in this time, so there is no version to compare.
        </p>
      ) : (
        <div className="space-y-1">
          {capped && (
            <p
              className="text-xs text-muted-foreground m-0"
              data-testid="overlord-flow-versions-capped"
            >
              {CAPPED_READ_NOTE}
            </p>
          )}
          {/* Focusable: on a narrow screen the keyboard must reach the columns. */}
          <div
            className="overflow-x-auto"
            role="region"
            aria-label="The numbers of each version of the overlord"
            tabIndex={0}
          >
            <table
              className="relative w-full text-left text-xs"
              data-testid="overlord-flow-versions-table"
            >
              <caption className="sr-only">
                The numbers of each version of the overlord, the oldest first
              </caption>
              <thead className="text-muted-foreground">
                <tr>
                  {HEADS.map((head) => (
                    <th
                      key={head}
                      scope="col"
                      className="min-w-16 font-normal pb-1 pr-3 align-bottom"
                    >
                      {head}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {groups.map((g, i) => (
                  <tr
                    key={g.version === null ? "no-version" : `v:${g.version}`}
                    data-testid="overlord-flow-versions-row"
                  >
                    <th
                      scope="row"
                      className="font-mono font-normal py-1 pr-3"
                      title={
                        g.version === null
                          ? "These rounds did not record their version, or missed a part of it."
                          : undefined
                      }
                    >
                      {groupVersionWords(g.version)}
                    </th>
                    <ChangedCell groups={groups} index={i} />
                    <CountCell n={g.passes} />
                    <CountCell n={g.censusPasses} />
                    <CountCell n={g.closed} />
                    <MetricCell
                      m={g.medianSecs}
                      format={durationWords}
                      why="none closed"
                    />
                    <MetricCell
                      m={g.p90Secs}
                      format={durationWords}
                      why="none closed"
                    />
                    <CountCell n={g.nudged} />
                    <MetricCell
                      m={g.progressRate}
                      format={percentWords}
                      why="no message that a later round measured"
                    />
                    <MetricCell
                      m={g.finishRate}
                      format={percentWords}
                      why="no message whose end is known"
                    />
                    {unchangedState(g, unchangedMinPasses) === "too-few" ? (
                      <td
                        className="whitespace-nowrap py-1 pr-3"
                        title={`${NOT_KNOWN}: it takes ${unchangedMinPasses} complete rounds to see it`}
                      >
                        {NOT_KNOWN}
                      </td>
                    ) : (
                      <CountCell
                        n={
                          unchangedState(g, unchangedMinPasses) === "unknown"
                            ? undefined
                            : g.unchanged
                        }
                        cut={g.unchangedTruncated !== false}
                      />
                    )}
                    <MetricCell
                      m={g.latestUnknownShare}
                      format={percentWords}
                      why="the last round has no tabs"
                    />
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p
            className="text-[11px] text-muted-foreground m-0"
            data-testid="overlord-flow-versions-caption"
          >
            A new version starts when a part of the overlord or the runner
            changes; the oldest stands first. Each line counts only its own
            rounds, so what another version saw is missing in it: a time can be
            shorter than it really was, and a 0 under &ldquo;stayed the
            same&rdquo; does not prove that there was none.
          </p>
        </div>
      )}
    </CollapsiblePanel>
  );
}
