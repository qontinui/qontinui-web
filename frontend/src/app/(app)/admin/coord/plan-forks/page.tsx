"use client";

/**
 * /admin/coord/plan-forks: documents the plan library stores more than once.
 *
 * The operator comes here from a marker on Plans, to find out whether a second
 * copy is a problem and what it says. Nearly always it is an old record that
 * nobody has to settle, so the page opens on that answer, and a row opens on
 * the text. `forkStatus.ts` holds every reading.
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useSearchParams } from "next/navigation";
import {
  HealthStrip,
  NAVIGATION_ONLY_PROPS,
  RecordDetail,
  RecordList,
  RecordRow,
  RefreshButton,
  SearchBox,
  StatusBadge,
  relativeTime,
} from "@/components/console";
import {
  useGuardedPoll,
  type ReadGuard,
} from "@/components/admin/coord/useGuardedPoll";
import { planRest } from "@/components/admin/coord/planStatus";
import { Button } from "@/components/ui/button";
import { useOptionalTenant } from "@/contexts/tenant-context";
import { httpClient } from "@/services/service-factory";
import { planTitle } from "../plans/planList";
import { ForkDetail } from "./ForkDetail";
import {
  FORK_PALETTE,
  deriveForkList,
  describeForks,
  describeTenantContest,
  extraCopySavedAt,
  matchesSearch,
  rowStatus,
  rowTitle,
  scannedCopy,
  statusWords,
  type ContestedTenantRow,
  type DivergentResponse,
  type ForkRow,
} from "./forkStatus";

const ENDPOINT = "/api/v1/plan-library/divergent";
const POLL_INTERVAL_MS = 60_000;
/** Rows a group shows before "Show N more". */
const GROUP_SHOWN = 5;

/** The title, with the time under it on a narrow row. */
function RowLabel({ title, under }: { title: string; under: string }) {
  return (
    <>
      <span
        className="@max-[45rem]/record-row:line-clamp-2 @max-[45rem]/record-row:whitespace-normal"
        title={title}
      >
        {title}
      </span>
      <span className="block truncate text-xs text-muted-foreground @min-[45rem]/record-row:hidden">
        {under}
      </span>
    </>
  );
}

function CopiesRow({
  row,
  now,
  expanded,
  onToggle,
}: {
  row: ForkRow;
  now: number;
  expanded: boolean;
  onToggle: () => void;
}) {
  const { variants } = row.group;
  const status = rowStatus(row, now);
  const saved = `saved ${relativeTime(extraCopySavedAt(variants), { absent: "at an unknown time" })}`;
  const live = row.type === "copies" ? scannedCopy(variants) : null;
  return (
    <RecordRow
      data-testid="coord-fork-row"
      label={<RowLabel title={rowTitle(row)} under={saved} />}
      attention={status.attention}
      status={
        <>
          {live && (
            <span className="shrink-0 text-xs text-muted-foreground">
              {statusWords(live.status)}
            </span>
          )}
          <StatusBadge status={status} palette={FORK_PALETTE} />
        </>
      }
      time={
        <span className="hidden w-24 shrink-0 text-right text-xs text-muted-foreground @min-[45rem]/record-row:inline">
          {saved}
        </span>
      }
      expanded={expanded}
      onToggle={onToggle}
    >
      <ForkDetail row={row} now={now} />
    </RecordRow>
  );
}

function ProjectRow({
  row,
  project,
  expanded,
  onToggle,
}: {
  row: ContestedTenantRow;
  project: string | null;
  expanded: boolean;
  onToggle: () => void;
}) {
  const status = describeTenantContest(row, project);
  const saved = `saved ${relativeTime(row.updated_at, { absent: "at an unknown time" })}`;
  return (
    <RecordRow
      data-testid="coord-fork-project-row"
      label={<RowLabel title={nameOf(row)} under={saved} />}
      attention={status.attention}
      status={
        <StatusBadge
          status={{
            ...status,
            label: project === null ? status.label : `Now under ${project}`,
          }}
          palette={FORK_PALETTE}
        />
      }
      time={
        <span className="hidden w-24 shrink-0 text-right text-xs text-muted-foreground @min-[45rem]/record-row:inline">
          {saved}
        </span>
      }
      expanded={expanded}
      onToggle={onToggle}
    >
      <RecordDetail
        data-testid="coord-fork-project-detail"
        why={<p>{status.reason}</p>}
        raw={
          <details className="text-xs text-muted-foreground">
            <summary className="cursor-pointer">Technical details</summary>
            <div className="mt-2 font-mono [overflow-wrap:anywhere]">
              <div>{row.slug}</div>
              <div>type: {row.kind}</div>
              <div>project id: {row.tenant_id ?? "not recorded"}</div>
              <div>id: {row.id}</div>
            </div>
          </details>
        }
      />
    </RecordRow>
  );
}

/** No title is served for these, so the file name is put into words. */
function nameOf(row: ContestedTenantRow): string {
  return planTitle(planRest(row.slug).replace(/-/g, " "), row.slug);
}

function Group<T>({
  title,
  testId,
  items,
  total,
  itemKey,
  renderRow,
  searching,
  openOnly,
  unread,
  stale,
}: {
  title: string;
  testId: string;
  items: T[];
  /** The route's own count, when it may list fewer. */
  total?: number | null;
  itemKey: (item: T) => string;
  renderRow: (
    item: T,
    ctx: { expanded: boolean; onToggle: () => void }
  ) => ReactNode;
  searching: boolean;
  /** The search left one row on the page: it starts open. */
  openOnly: boolean;
  /** The route did not send this list whole. */
  unread: boolean;
  stale: boolean;
}) {
  const [all, setAll] = useState(false);
  /** `undefined` until a row is pressed. */
  const [open, setOpen] = useState<string | null | undefined>(undefined);
  const section = useRef<HTMLElement>(null);
  // The button that was pressed is gone: go on at the first row it added.
  useEffect(() => {
    if (!all) return;
    section.current
      ?.querySelectorAll<HTMLElement>("[data-console-row]")
      [GROUP_SHOWN]?.focus();
  }, [all]);
  const shown = all || searching ? items : items.slice(0, GROUP_SHOWN);
  const rest = items.length - shown.length;
  const first = items[0];
  const openKey =
    open !== undefined
      ? open
      : openOnly && first !== undefined
        ? itemKey(first)
        : null;
  // A capped list still has its own total.
  const capped = items.length > 0 && total != null && total > items.length;
  const count = searching
    ? items.length
    : capped
      ? total
      : unread
        ? null
        : items.length;
  return (
    <section ref={section} className="space-y-2" data-testid={testId}>
      <h2 className="text-sm font-semibold">
        {title}{" "}
        <span className="font-normal text-muted-foreground">
          ({count ?? "–"})
        </span>
      </h2>
      {unread && !(capped && !searching) && (
        <p className="text-sm text-amber-200" data-testid={`${testId}-unread`}>
          This list was not read in full. There may be more.
        </p>
      )}
      {!searching && capped && (
        <p className="text-sm text-muted-foreground">
          The newest {items.length} of {total}.
        </p>
      )}
      <RecordList
        items={shown}
        itemKey={itemKey}
        expandedKey={openKey}
        onExpandedKeyChange={setOpen}
        empty={
          unread ? null : (
            <p
              className="text-sm text-muted-foreground"
              data-testid={`${testId}-empty`}
            >
              {stale ? "None at the last good read." : "None."}
            </p>
          )
        }
        renderRow={renderRow}
      />
      {rest > 0 && (
        <div className="flex justify-center pt-1">
          <Button
            {...NAVIGATION_ONLY_PROPS}
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setAll(true)}
            aria-label={`Show ${rest} more: ${title}`}
            data-testid={`${testId}-more`}
          >
            Show {rest} more
          </Button>
        </div>
      )}
    </section>
  );
}

export default function CoordPlanForksPage() {
  const [data, setData] = useState<{
    body: DivergentResponse;
    readAt: number;
  } | null>(null);
  /** When the last read failed. A time, so each failure renders again and "read
   *  … ago" keeps counting. */
  const [failedAt, setFailedAt] = useState<number | null>(null);
  const readFailed = failedAt !== null;
  const tenants = useOptionalTenant()?.tenants ?? [];

  // `?q=` fills the box; a later link with another `?q=` fills it again.
  const linked = useSearchParams().get("q") ?? "";
  const [q, setQ] = useState(linked);
  const [followed, setFollowed] = useState(linked);
  if (followed !== linked) {
    setFollowed(linked);
    setQ(linked);
  }
  const wanted = q.trim();
  const searching = wanted !== "";

  const fetchData = useCallback(async (guard: ReadGuard) => {
    try {
      const body = await httpClient.get<DivergentResponse>(ENDPOINT);
      if (!guard.isNewest()) return;
      setData({ body, readAt: Date.now() });
      setFailedAt(null);
    } catch {
      if (!guard.isCurrentQuestion()) return;
      setFailedAt(Date.now());
    }
  }, []);
  const { refresh } = useGuardedPoll({
    read: fetchData,
    intervalMs: POLL_INTERVAL_MS,
  });

  const now = data?.readAt ?? 0;
  const list = useMemo(
    () => (data === null ? null : deriveForkList(data.body, data.readAt)),
    [data]
  );
  const headline = describeForks(list, readFailed);
  const detail = [
    headline.detail,
    data && `read ${relativeTime(new Date(data.readAt).toISOString())}`,
  ]
    .filter(Boolean)
    .join(" · ");

  const found = (row: ForkRow) =>
    matchesSearch(
      wanted,
      row.group.slug,
      ...row.group.variants.map((v) => v.title)
    );
  const shown = list && {
    look: list.look.filter(found),
    copies: list.copies.filter(found),
    names: list.names.filter(found),
    projects: list.projects.filter((r) => matchesSearch(wanted, r.slug)),
  };
  const matches = shown
    ? shown.look.length +
      shown.copies.length +
      shown.names.length +
      shown.projects.length
    : 0;
  const partial =
    list !== null &&
    (list.unread.copies || list.unread.names || list.unread.projects);

  const group = {
    searching,
    openOnly: searching && matches === 1,
    stale: readFailed,
  };
  const renderRow = (
    row: ForkRow,
    ctx: { expanded: boolean; onToggle: () => void }
  ) => (
    <CopiesRow
      row={row}
      now={now}
      expanded={ctx.expanded}
      onToggle={ctx.onToggle}
    />
  );
  /** While searching, a group with no match is left out. */
  const has = (items: unknown[]) => !searching || items.length > 0;

  return (
    <div className="space-y-4 p-3 sm:p-6" data-testid="coord-plan-forks-page">
      <HealthStrip
        level={headline.level}
        headline={headline.headline}
        detail={detail || undefined}
        data-testid="coord-plan-forks-health"
      />

      <div className="flex items-center gap-2">
        <SearchBox
          applied={q}
          onSearch={setQ}
          placeholder="Search title or file name"
          label="Search the copies"
          data-testid="coord-plan-forks-search"
        />
        <RefreshButton
          onRefresh={refresh}
          label="Refresh the copies"
          title="Reads the library again. The list also refreshes every minute."
          data-testid="coord-plan-forks-refresh"
        />
      </div>

      {shown === null || list === null ? (
        !readFailed && (
          <RecordList
            items={[]}
            itemKey={() => ""}
            renderRow={() => null}
            loaded={false}
            skeletonRows={GROUP_SHOWN}
          />
        )
      ) : searching && matches === 0 ? (
        <p
          className="text-sm text-muted-foreground"
          data-testid="coord-plan-forks-no-match"
        >
          {partial
            ? `Nothing in the part that was read matches “${wanted}”.`
            : readFailed
              ? `Nothing matched “${wanted}” at the last good read.`
              : `No document listed here matches “${wanted}”.`}
        </p>
      ) : (
        // A new search starts with its own rows open or closed.
        <div className="space-y-4" key={wanted}>
          {shown.look.length > 0 && (
            <Group
              {...group}
              title="Copies to compare"
              testId="coord-fork-look"
              items={shown.look}
              unread={false}
              itemKey={(r) => r.key}
              renderRow={renderRow}
            />
          )}
          {has(shown.copies) && (
            <Group
              {...group}
              title="Saved more than once"
              testId="coord-fork-copies"
              items={shown.copies}
              unread={list.unread.copies}
              itemKey={(r) => r.key}
              renderRow={renderRow}
            />
          )}
          {has(shown.names) && (
            <Group
              {...group}
              title="Different documents with one name"
              testId="coord-fork-names"
              items={shown.names}
              unread={list.unread.names}
              itemKey={(r) => r.key}
              renderRow={renderRow}
            />
          )}
          {has(shown.projects) && (
            <Group
              {...group}
              title="Saved by two projects"
              testId="coord-fork-projects"
              items={shown.projects}
              total={list.projectsTotal}
              unread={list.unread.projects}
              itemKey={(r) => r.id}
              renderRow={(row, ctx) => (
                <ProjectRow
                  row={row}
                  project={
                    tenants.find((t) => t.id === row.tenant_id)?.name ?? null
                  }
                  expanded={ctx.expanded}
                  onToggle={ctx.onToggle}
                />
              )}
            />
          )}
          <p className="text-xs text-muted-foreground">
            An extra copy can appear in the plan list with its old status. It
            stays until the library can remove copies, which is not built yet.
          </p>
        </div>
      )}
    </div>
  );
}
