"use client";

import type { ReactNode } from "react";
import { Boxes } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { OperatorOnly, usePresentationMode } from "@/components/presentation";
import { useTwinCatalog } from "../_hooks/useTwinCatalog";
import { useTwinWords } from "../_hooks/useTwinWords";
import { failureTail } from "../_lib/failure-text";
import type { TwinCatalogEntry } from "../_lib/types";

/**
 * The computed `observed` bit, from coord's newest twin-fidelity report.
 * `null` is UNKNOWN — no report yet, or the report does not measure this
 * row — and renders as such, never as "no".
 */
function ObservedBadge({
  observed,
}: {
  observed: TwinCatalogEntry["observed"];
}) {
  if (observed === null) {
    return (
      <Badge variant="outline" className="text-muted-foreground">
        UNKNOWN
      </Badge>
    );
  }
  return (
    <Badge variant={observed ? "default" : "destructive"}>
      {observed ? "observed" : "blind"}
    </Badge>
  );
}

/**
 * Every observer an agent can query, one row each. Fixed layout: the widths
 * below add up to 100 %, so the seven columns fit the page body at every
 * supported width, and what is longer than its column wraps inside it.
 */
function CatalogTable({ entries }: { entries: readonly TwinCatalogEntry[] }) {
  return (
    <Table className="table-fixed">
      <TableHeader>
        <TableRow>
          <TableHead className="w-[18%] px-2">Surface</TableHead>
          <TableHead className="w-[23%] px-2">Description</TableHead>
          <TableHead className="w-[16%] px-2">Query tool</TableHead>
          <TableHead className="w-[12%] px-2">Params</TableHead>
          <TableHead className="w-[12%] px-2">Kind</TableHead>
          <TableHead className="w-[8%] px-2">Declared</TableHead>
          <TableHead className="w-[11%] px-2">Self-check</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {entries.map((entry) => (
          <TableRow key={entry.id} data-testid={`catalog-row-${entry.id}`}>
            <TableCell className="px-2 font-medium wrap-anywhere">
              {entry.id}
            </TableCell>
            <TableCell className="px-2 wrap-anywhere text-muted-foreground">
              {entry.description}
            </TableCell>
            <TableCell className="px-2">
              <code className="text-xs wrap-anywhere">{entry.query_tool}</code>
            </TableCell>
            <TableCell className="px-2">
              {!entry.params || entry.params.length === 0 ? (
                <span className="text-xs text-muted-foreground">—</span>
              ) : (
                <code className="text-xs wrap-anywhere">
                  {entry.params.join(", ")}
                </code>
              )}
            </TableCell>
            <TableCell className="px-2">
              {entry.kind === null ? (
                <span className="text-xs text-muted-foreground">—</span>
              ) : (
                <Badge
                  variant={entry.kind === "snapshot" ? "secondary" : "outline"}
                >
                  {entry.kind}
                </Badge>
              )}
            </TableCell>
            <TableCell className="px-2">
              <Badge
                variant={
                  entry.declared_status === "live" ? "secondary" : "outline"
                }
              >
                {entry.declared_status}
              </Badge>
            </TableCell>
            <TableCell
              className="px-2"
              data-testid={`catalog-observed-${entry.id}`}
            >
              <ObservedBadge observed={entry.observed} />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function CatalogNotice({
  children,
  "data-testid": testId,
}: {
  children: ReactNode;
  "data-testid"?: string;
}) {
  return (
    <div
      data-testid={testId}
      className="rounded-lg border border-dashed border-border py-8 text-center text-sm text-muted-foreground"
    >
      {children}
    </div>
  );
}

/**
 * Queryable surface — coord's authoritative catalog of the `coord_query_*` twin
 * observers. This is the single source of truth for *which* surfaces are
 * queryable (the same list the agent Q&A meta-answer expands into its
 * `{{twin-catalog}}` token) and for which of them the matrix above probes.
 *
 * Two availability columns, never one: `declared_status` is what the catalog
 * DECLARES ("live" for a wired observer — a declaration, not an observation),
 * and `observed` is what coord's newest twin-fidelity report COMPUTED. A row
 * the report does not measure, or any row before a report exists, reads
 * UNKNOWN.
 *
 * The table is a list of tool names, so it is the operator's alone. While
 * presenting, the section says what the catalogue is and how many parts it
 * covers, or why it could not be read.
 */
export function TwinCatalog() {
  const { data, isLoading, isError, error } = useTwinCatalog();
  const { presenting } = usePresentationMode();
  const { catalog: words } = useTwinWords();
  const entries = data?.entries ?? [];
  const listed =
    !isLoading && !isError && !data?.coord_error && entries.length > 0;
  // Parts, not rows: one part can answer through several tools.
  const parts = new Set(entries.map((entry) => entry.subspace)).size;

  return (
    <section className="space-y-3">
      <div className="flex items-center gap-2">
        <Boxes className="size-4 text-muted-foreground" aria-hidden />
        <h2 className="text-sm font-semibold">{words.heading}</h2>
        {data && (
          <OperatorOnly>
            <span className="text-xs text-muted-foreground">
              {data.total} observer{data.total === 1 ? "" : "s"}
            </span>
          </OperatorOnly>
        )}
      </div>
      {/* The presented line counts what was listed, so it waits for a list. */}
      {(listed || !presenting) && (
        <p className="text-xs text-muted-foreground">{words.intro(parts)}</p>
      )}

      {isLoading ? (
        <div className="py-8 text-center text-sm text-muted-foreground">
          {words.loading}
        </div>
      ) : isError ? (
        <CatalogNotice data-testid="twin-catalog-error">
          {/* The message quotes the upstream body: the operator's alone. */}
          {words.failed(failureTail(error, presenting))}
        </CatalogNotice>
      ) : data?.coord_error ? (
        <CatalogNotice data-testid="twin-catalog-coord-error">
          {words.unavailable(data.coord_error)}
        </CatalogNotice>
      ) : listed ? (
        <OperatorOnly>
          <div className="rounded-lg border border-border">
            <CatalogTable entries={entries} />
          </div>
        </OperatorOnly>
      ) : (
        <CatalogNotice>{words.empty}</CatalogNotice>
      )}
    </section>
  );
}
