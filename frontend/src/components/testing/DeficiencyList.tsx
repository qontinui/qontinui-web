"use client";

import { useEffect, useRef, useState } from "react";
import { Download, Search } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { passFocusOn } from "@/lib/pass-focus-on";
import {
  useDeficiencies,
  useDeficiencyCount,
  useExportDeficiencies,
} from "@/hooks/useTesting";
import type {
  DeficiencyFilters,
  DeficiencyStatus,
} from "@/services/testing-service";

import { DeficiencyCard } from "./DeficiencyCard";
import { ListFilter } from "./ListFilter";
import { PagedList } from "./PagedList";
import {
  DEFICIENCY_SEVERITY_WORDS,
  DEFICIENCY_STATUS_WORDS,
} from "./deficiency-words";

const DEFICIENCIES_PER_PAGE = 20;

/** The API refuses a longer text. */
const LONGEST_SEARCH = 200;

interface DeficiencyListProps {
  projectId: string;
  /** Only those of one run. */
  testRunId?: string;
}

/** The deficiencies of a project, or of one of its runs, newest first. */
export function DeficiencyList(props: DeficiencyListProps) {
  // Another project starts anew: no row, no filter and no page of the old one.
  return (
    <DeficienciesOf
      key={`${props.projectId} ${props.testRunId ?? ""}`}
      {...props}
    />
  );
}

const NO_FILTER = { severity: "all", status: "all" };

function DeficienciesOf({ projectId, testRunId }: DeficiencyListProps) {
  // The question is which of them nobody has dealt with yet.
  const [chosen, setChosen] = useState({ ...NO_FILTER, status: "open" });
  const [search, setSearch] = useState("");
  const [typed, setTyped] = useState("");
  const [page, setPage] = useState(1);
  /** The last one that got a status which the filter leaves out. */
  const [leaving, setLeaving] = useState<{
    id: string;
    title: string;
    status: DeficiencyStatus;
    /** Its place in the list. */
    index: number;
  } | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const cardsRef = useRef<HTMLDivElement>(null);

  const all = { project_id: projectId, test_run_id: testRunId };
  const filters: DeficiencyFilters & { project_id: string } = {
    ...all,
    ...(chosen.severity !== "all" && {
      severity: chosen.severity as DeficiencyFilters["severity"],
    }),
    ...(chosen.status !== "all" && {
      status: chosen.status as DeficiencyFilters["status"],
    }),
    ...(search && { search }),
  };
  const read = useDeficiencies({
    ...filters,
    page,
    page_size: DEFICIENCIES_PER_PAGE,
  });
  const exportDeficiencies = useExportDeficiencies();

  const hasFilter = chosen.severity !== "all" || chosen.status !== "all";
  // An empty list of open ones does not say whether any was ever reported.
  const count = useDeficiencyCount(
    all,
    read.data?.total === 0 && (hasFilter || search !== "")
  );

  const hasLeft =
    leaving !== null &&
    read.data !== undefined &&
    !read.data.items.some(({ id }) => id === leaving.id);
  const place = leaving?.index ?? 0;
  useEffect(() => {
    if (!hasLeft) return;
    passFocusOn(() => {
      const titles =
        cardsRef.current?.querySelectorAll<HTMLElement>("h3 button");
      return titles?.[place] ?? headingRef.current;
    });
  }, [hasLeft, place]);

  const choose = (changed: Partial<typeof NO_FILTER>) => {
    setChosen({ ...chosen, ...changed });
    setPage(1);
    setLeaving(null);
  };
  const searchFor = (text: string) => {
    setTyped(text);
    setSearch(text.trim());
    setPage(1);
    setLeaving(null);
  };

  return (
    <PagedList
      title="Deficiencies"
      what="the deficiencies"
      read={read}
      headingRef={headingRef}
      page={page}
      onPageChange={(next) => {
        setPage(next);
        // A page that has lost its last row gives way by itself.
        if (read.data?.items.length !== 0) setLeaving(null);
      }}
      isFiltered={(hasFilter || search !== "") && count.data !== 0}
      onClear={() => (search ? searchFor("") : choose(NO_FILTER))}
      clearLabel={search ? "Clear search" : "Clear the filters"}
      nothingFits={
        search ? (
          <>
            <p>{`No deficiency matches "${search}".`}</p>
            {hasFilter && <p>The filters above apply to the search, too.</p>}
          </>
        ) : (
          "No deficiency fits these filters."
        )
      }
      nothing={
        testRunId
          ? "No deficiency has been reported for this run. The Qontinui runner does not report any yet."
          : "No deficiency has been reported for this project. The Qontinui runner does not report any yet. Steps that failed are on the overview."
      }
      actions={
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            if (!exportDeficiencies.isPending)
              exportDeficiencies.mutate({ filters, format: "csv" });
          }}
          // Not `disabled`: the browser would take the focus away.
          aria-disabled={exportDeficiencies.isPending}
          className="aria-disabled:cursor-default aria-disabled:opacity-50 border-border-default hover:border-brand-primary hover:text-brand-primary"
        >
          <Download className="w-4 h-4 mr-2" />
          {exportDeficiencies.isPending ? "Exporting…" : "Export"}
        </Button>
      }
      filters={
        <>
          <div className="flex flex-wrap gap-3">
            <form
              className="flex min-w-64 flex-1 gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                searchFor(typed);
              }}
            >
              <Input
                aria-label="Text to search for"
                placeholder="Search deficiencies..."
                maxLength={LONGEST_SEARCH}
                value={typed}
                onChange={(event) => setTyped(event.target.value)}
                className="bg-surface-canvas/50 border-border-default focus:border-brand-primary"
              />
              <Button
                type="submit"
                aria-label="Search"
                className="bg-brand-primary hover:bg-brand-primary/80 text-black"
              >
                <Search className="w-4 h-4" />
              </Button>
            </form>
            <ListFilter
              name="Severity"
              all="All severities"
              value={chosen.severity}
              onChange={(severity) => choose({ severity })}
              options={Object.entries(DEFICIENCY_SEVERITY_WORDS)}
            />
            <ListFilter
              name="Status"
              all="All statuses"
              value={chosen.status}
              onChange={(status) => choose({ status })}
              options={Object.entries(DEFICIENCY_STATUS_WORDS)}
            />
          </div>
          {/* Always there: a screen reader may not say the first text of a
              region that arrives together with it. */}
          <div role="status">
            {hasLeft && (
              <p className="mt-3 text-sm">
                {`“${leaving.title}” is now ${DEFICIENCY_STATUS_WORDS[leaving.status]}. The status filter leaves it out of this list.`}
              </p>
            )}
          </div>
        </>
      }
    >
      {(deficiencies) => (
        <div ref={cardsRef} className="space-y-4">
          {deficiencies.map((deficiency, index) => (
            <DeficiencyCard
              key={deficiency.id}
              deficiency={deficiency}
              onStatusChanged={(status) => {
                if (chosen.status !== "all" && chosen.status !== status) {
                  const { id, title } = deficiency;
                  setLeaving({ id, title, status, index });
                }
              }}
            />
          ))}
        </div>
      )}
    </PagedList>
  );
}
