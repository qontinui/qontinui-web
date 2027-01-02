"use client";

/** Every tab that one round looked at, and what it found and did there. */

import Link from "next/link";
import { useMemo } from "react";
import { sessionHref } from "../../_shared/links";
import { useSessionTitles } from "../_hooks/useSessionTitles";
import { rowName } from "../_lib/overlordFlowStatus";
import {
  accountWords,
  actionWords,
  asRecorded,
  reasonsWords,
  type PassRow,
} from "../_lib/overlordPasses";
import { stateWords } from "../_lib/tabWords";

const HEADS = ["session", "state", "account", "what the round did", "why"];

/** Why the tab is in its state; what has no words here opens on request. */
function Why({ row }: { row: PassRow }) {
  const recorded = asRecorded(row);
  return (
    <td className="py-1">
      {reasonsWords(row)}
      {recorded.length > 0 && (
        <details className="text-muted-foreground" data-console-raw="">
          <summary className="cursor-pointer">as recorded</summary>
          <span className="break-words">{recorded.join("; ")}</span>
        </details>
      )}
    </td>
  );
}

export function PassRows({ rows }: { rows: PassRow[] }) {
  const titleOf = useSessionTitles(
    useMemo(() => rows.map((r) => r.claudeSessionId), [rows])
  );
  return (
    // Focusable: a table with no links in it still has to scroll by keyboard.
    <div
      className="max-h-96 w-full overflow-auto"
      role="region"
      aria-label="The tabs of this round"
      tabIndex={0}
    >
      <table
        className="relative w-full text-left text-xs"
        data-testid="overlord-flow-pass-rows"
      >
        <caption className="sr-only">
          Every tab that this round looked at; those that it could not read
          stand first
        </caption>
        <thead className="text-muted-foreground">
          <tr>
            {HEADS.map((head) => (
              <th key={head} scope="col" className="font-normal pb-1 pr-3">
                {head}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const id = r.claudeSessionId;
            const name = rowName(
              r.sessionName ?? titleOf(id),
              id,
              r.terminalId
            );
            return (
              <tr
                key={r.terminalId}
                className="align-top"
                data-testid="overlord-flow-pass-row"
              >
                <th scope="row" className="font-normal py-1 pr-3">
                  {id ? (
                    <Link
                      href={sessionHref(id)}
                      className="text-primary underline-offset-4 hover:underline"
                    >
                      {name}
                    </Link>
                  ) : (
                    name
                  )}
                </th>
                <td className="py-1 pr-3">{stateWords(r.verdict)}</td>
                <td className="py-1 pr-3">{accountWords(r)}</td>
                <td className="py-1 pr-3">{actionWords(r)}</td>
                <Why row={r} />
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
