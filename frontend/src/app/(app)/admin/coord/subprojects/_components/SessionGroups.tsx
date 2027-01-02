"use client";

/**
 * The tab "Session groups" of /admin/coord/subprojects: every subproject of
 * the tenant, and which have stopped.
 *
 * Plan `2026-11-08-subprojects-group-sessions-gates-and-plans-and-say-why-one-stalled`
 * Phase 6 (D12). A subproject groups the sessions, gates, work units and PRs
 * of one piece of work; coord computes whether anything is still moving it
 * (D1, D6) and caches that verdict, with its `as_of`, for this list. The page
 * composes the console primitives only (style guide §6.4; §3.16 records what
 * it adds):
 *
 * - **R1** — a `HealthStrip` over the counts the tabs show: red when anything
 *   needs you or is stalled, amber when a count is stale, failed or not taken
 *   or a verdict is unknown, green only on a measured zero.
 * - **R6** — `PageTabs` with live counts — Open · Needs you · Stalled ·
 *   Working · Waiting · Done · All — each coord's own count for its view, `–`
 *   until read. Open (the default) is every open subproject that is not done.
 *   One-offs, scheduled and merged subprojects are listed under All only; a
 *   tab says how many of its rows it folded there.
 * - **R2/R4/R5** — one `RecordRow` per subproject: sessions live/total · title
 *   · headline badge · top reason · last activity and the verdict's as-of.
 *   The row expands in place and carries "Open subproject ↗" (the detail page
 *   is a workspace: actions, history).
 * - **R3** — colours only through `subprojectStatus.ts`'s registered palette.
 * - **Topic** (topics plan D9) — each row names its topic from the list's own
 *   `topic` field, read beside the response's `topics_status`: a topic's
 *   title, "no topic" (`null` under `ok`), or `–` when unknown (`null` under
 *   `unavailable:<reason>`, or a coord that sends no `topics_status`) — never
 *   "no topic" on a guess. "Group by topic" groups this page's rows by topic,
 *   with "No topic" last; while topics are unknown it is disabled and its
 *   title names why. No per-topic read is made.
 *
 * A read that never answered is UNKNOWN with its reason — a pending migration
 * (`schema_migration_pending`) and an undeployed door are said as what they
 * are — never an empty list.
 */

import { useCallback, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/button";
import {
  HealthStrip,
  PageTabs,
  RecordDetail,
  RecordList,
  RecordRow,
  RefreshButton,
  RowTime,
  SearchBox,
  StatusBadge,
  type HealthBadge,
} from "@/components/console";
import { countText } from "@/components/console/FilterTabs";
import { RawTexts } from "@/components/admin/coord/plan-progress/planPageParts";
import {
  SUBPROJECT_HEADLINE_PALETTE,
  SUBPROJECT_TABS,
  SUBPROJECT_TAB_LABEL,
  countNoteOf,
  deriveSubprojectStatus,
  deriveSubprojectsHealth,
  describeEmptyView,
  foldedReason,
  groupByTopic,
  ofCountWords,
  projectStateWords,
  readFailureWords,
  rowTopicOf,
  rowTopicWords,
  sessionsText,
  sessionsTitle,
  tabOf,
  type CountReading,
  type RowTopic,
  type SubprojectTab,
  type TopicsAvailability,
} from "@/components/admin/coord/subprojects/subprojectStatus";
import type { SubprojectSummary } from "@/lib/api/operations/coordSubprojects";
import { useSubprojectsList } from "../_hooks/useSubprojectsList";

/** The group-by-topic toggle's title: what it does, or why it is off. */
function groupToggleTitle(topics: TopicsAvailability, on: boolean): string {
  if (topics.state !== "ok")
    return `Group by topic is off: topic data unknown — ${topics.reason}`;
  return on
    ? "Showing this page's subprojects grouped by topic."
    : "Group this page's subprojects by topic.";
}

/** The tabs whose rows leave one-offs, scheduled and merged ones to All. */
function foldsIntoAll(tab: SubprojectTab): boolean {
  return tab !== "all";
}

function badgeTone(r: CountReading, loud: "attention" | "waiting") {
  return r.value !== null && r.value > 0 ? loud : "muted";
}

export function SessionGroups({
  pageTabs,
}: {
  /** The tabs of the page, with the number of stalled groups that this view
   *  read: two numbers of the same thing would differ for a while. */
  pageTabs: ((stalled: number | null) => ReactNode) | null;
}) {
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const tab = tabOf(searchParams?.get("tab"));
  const [query, setQuery] = useState("");
  const [groupOn, setGroupOn] = useState(false);
  // One open row across every topic group (R5), and kept across a toggle.
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const list = useSubprojectsList(tab);

  const setTab = useCallback(
    (next: SubprojectTab) => {
      const params = new URLSearchParams(searchParams?.toString() ?? "");
      // Without the parameter the address is that of the page's first tab.
      params.set("tab", next);
      router.replace(`${pathname}?${params.toString()}`, { scroll: false });
    },
    [router, pathname, searchParams]
  );

  const health = useMemo(
    () => deriveSubprojectsHealth(list.counts),
    [list.counts]
  );

  const { rows } = list;
  const needle = query.trim();
  const { shown, matched, folded } = useMemo(() => {
    const lower = needle.toLowerCase();
    const matches = (s: SubprojectSummary) =>
      lower === "" ||
      s.title.toLowerCase().includes(lower) ||
      s.slug.toLowerCase().includes(lower) ||
      (s.goal ?? "").toLowerCase().includes(lower);
    const hit = rows.items.filter(matches);
    if (!foldsIntoAll(tab))
      return { shown: hit, matched: hit.length, folded: 0 };
    const kept = hit.filter((s) => foldedReason(s) === null);
    return {
      shown: kept,
      matched: hit.length,
      folded: hit.length - kept.length,
    };
  }, [rows.items, needle, tab]);

  const badges: HealthBadge[] = [
    {
      key: "needs_you",
      label: `needs you ${countText(list.counts.needs_you.value)}`,
      tone: badgeTone(list.counts.needs_you, "attention"),
      onClick: () => setTab("needs_you"),
      navigationOnly: true,
      "data-testid": "coord-subprojects-strip-needs-you",
    },
    {
      key: "stalled",
      label: `stalled ${countText(list.counts.stalled.value)}`,
      tone: badgeTone(list.counts.stalled, "attention"),
      onClick: () => setTab("stalled"),
      navigationOnly: true,
      "data-testid": "coord-subprojects-strip-stalled",
    },
    {
      key: "unknown",
      label: `unknown ${countText(list.counts.unknown.value)}`,
      tone: badgeTone(list.counts.unknown, "waiting"),
      title:
        "Open subprojects whose verdict coord has not computed, or could not read.",
      "data-testid": "coord-subprojects-strip-unknown",
    },
  ];

  const tabs = SUBPROJECT_TABS.map((t) => ({
    id: t,
    label: SUBPROJECT_TAB_LABEL[t],
    count: list.counts[t].value,
    // A kept or failed count says so on its tab (R6), not only on the strip.
    countNote: countNoteOf(list.counts[t]),
    attention:
      (t === "needs_you" || t === "stalled") && (list.counts[t].value ?? 0) > 0,
    testId: `coord-subprojects-tab-${t}`,
  }));

  const emptyText = describeEmptyView({
    tab,
    loaded: rows.loaded,
    failure: rows.failure,
    stale: rows.stale,
    query: needle,
    loadedRows: rows.items.length,
    matched,
    folded,
    more: rows.more,
  });

  const unattached = list.unattached;

  // Grouping needs every row's topic known: under unknown it stays off,
  // whatever the toggle was, rather than filing every row as "no topic".
  const topics = rows.topics;
  const canGroup = topics.state === "ok";
  const grouped = groupOn && canGroup;
  const groups = useMemo(
    () => (grouped ? groupByTopic(shown, topics) : []),
    [grouped, shown, topics]
  );
  const toggleTitle = groupToggleTitle(topics, grouped);

  return (
    <div
      className="p-3 sm:p-6 space-y-4 overflow-x-auto"
      data-testid="coord-subprojects-page"
      data-ui-bridge-id="coord-subprojects"
    >
      <HealthStrip
        level={health.level}
        headline={health.headline}
        detail={health.detail}
        badges={badges}
        data-testid="coord-subprojects-strip"
      />

      <div className="flex items-center gap-2">
        <SearchBox
          applied={query}
          onSearch={setQuery}
          placeholder="Search these groups"
          label="Search the groups that are loaded"
          data-testid="coord-subprojects-search"
        />
        <RefreshButton
          onRefresh={list.refresh}
          label="Re-read subprojects"
          title="Re-reads every count and this view's first page; the page also re-reads its rows every minute and its counts every two."
          data-testid="coord-subprojects-refresh"
        />
      </div>

      {pageTabs?.(list.counts.stalled.value)}

      <PageTabs
        tabs={tabs}
        active={tab}
        onChange={setTab}
        label="Which groups"
        testIdPrefix="coord-subprojects-filter"
      />

      {/* Group by topic (topics plan D9): groups the loaded rows by the
          topic coord's list serves on each row — no per-topic read. While
          the rows' topics are unknown it is disabled and says why, rather
          than grouping on a guess. */}
      <span
        className="inline-flex"
        title={toggleTitle}
        data-testid="coord-subprojects-group-by-topic-wrap"
      >
        <Button
          variant={grouped ? "secondary" : "outline"}
          size="sm"
          disabled={!canGroup}
          aria-pressed={grouped}
          aria-describedby="coord-subprojects-group-by-topic-why"
          onClick={() => setGroupOn((on) => !on)}
          data-testid="coord-subprojects-group-by-topic"
        >
          Group by topic
        </Button>
        <span id="coord-subprojects-group-by-topic-why" className="sr-only">
          {toggleTitle}
        </span>
      </span>

      {rows.stale && rows.failure && (
        <div
          className="text-xs text-amber-200"
          role="status"
          data-testid="coord-subprojects-rows-stale"
        >
          The latest read of this view failed. The rows below are from the last
          read that answered
          {rows.asOf ? (
            <>
              {" "}
              (<RowTime at={rows.asOf} verb="Read" />)
            </>
          ) : null}
          .
          <RawTexts texts={[readFailureWords(rows.failure)]} />
        </div>
      )}

      {grouped && shown.length > 0 ? (
        <div className="space-y-4" data-testid="coord-subprojects-topic-groups">
          {groups.map((g) => (
            <section
              key={g.key}
              className="space-y-1"
              data-testid="coord-subprojects-topic-group"
              data-topic-group={g.key}
            >
              <h3 className="m-0 text-xs font-medium text-muted-foreground">
                <span data-testid="coord-subprojects-topic-group-label">
                  {g.label}
                </span>{" "}
                <span className="font-mono">({g.items.length})</span>
                {g.topic && (
                  <>
                    {" "}
                    <Link
                      href={`/admin/coord/topics/${encodeURIComponent(g.topic.id)}`}
                      className="underline underline-offset-2 hover:text-foreground"
                    >
                      Open topic ↗
                    </Link>
                  </>
                )}
              </h3>
              <RecordList<SubprojectSummary>
                items={g.items}
                itemKey={(s) => s.id}
                expandedKey={expandedKey}
                onExpandedKeyChange={setExpandedKey}
                loaded
                empty={null}
                renderRow={(s, ctx) => (
                  <SubprojectRow s={s} topic={rowTopicOf(s, topics)} {...ctx} />
                )}
              />
            </section>
          ))}
        </div>
      ) : (
        <RecordList<SubprojectSummary>
          items={shown}
          itemKey={(s) => s.id}
          expandedKey={expandedKey}
          onExpandedKeyChange={setExpandedKey}
          loaded={rows.loaded || rows.failure !== null}
          empty={
            <div
              className="text-sm text-muted-foreground"
              data-testid="coord-subprojects-empty"
            >
              {emptyText}
              {rows.failure && !rows.loaded && (
                <RawTexts texts={[readFailureWords(rows.failure)]} />
              )}
            </div>
          }
          renderRow={(s, ctx) => (
            <SubprojectRow s={s} topic={rowTopicOf(s, topics)} {...ctx} />
          )}
        />
      )}

      {folded > 0 && shown.length > 0 && (
        <p
          className="m-0 text-xs text-muted-foreground"
          data-testid="coord-subprojects-folded"
        >
          {folded} more on this page {folded === 1 ? "is" : "are"} a one-off,
          scheduled or merged subproject, listed under{" "}
          <button
            type="button"
            className="underline underline-offset-2 hover:text-foreground"
            onClick={() => setTab("all")}
          >
            All
          </button>
          .
        </p>
      )}

      {rows.loaded && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span data-testid="coord-subprojects-page-count">
            {rows.items.length} loaded
            {ofCountWords(list.counts[tab])}
            {rows.more ? "; more are available" : ""}.
          </span>
          {rows.pages > 1 && (
            <span data-testid="coord-subprojects-rows-paused">
              These rows are as of{" "}
              <RowTime
                at={rows.asOf}
                verb="Read"
                absent={{
                  label: "an unknown time",
                  title: "coord did not date the first page.",
                }}
              />
              ; with more than one page loaded the rows are not re-read every
              minute — Refresh starts again from the first page.
            </span>
          )}
          {rows.more && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => void list.loadMore()}
              disabled={list.loadingMore}
              data-testid="coord-subprojects-load-more"
            >
              {list.loadingMore ? "Loading…" : "Load more"}
            </Button>
          )}
          {list.loadMoreFailure && (
            <div
              className="text-destructive"
              role="status"
              data-testid="coord-subprojects-load-more-failed"
            >
              Loading more failed. The rows above are unaffected.
              <RawTexts texts={[readFailureWords(list.loadMoreFailure)]} />
            </div>
          )}
        </div>
      )}

      <div
        className="text-xs text-muted-foreground"
        data-testid="coord-subprojects-unattached"
      >
        Work units that belong to no subproject:{" "}
        <span className="font-mono text-foreground">
          {countText(unattached.value)}
        </span>
        {unattached.failure
          ? unattached.value !== null
            ? " — the last good count; the latest read failed."
            : " — could not be read."
          : unattached.value === null
            ? unattached.answered
              ? " — coord did not count them (unknown, not zero)."
              : " — not read yet."
            : list.unattachedByClass &&
                Object.keys(list.unattachedByClass).length > 0
              ? ` (${Object.entries(list.unattachedByClass)
                  .map(([cls, n]) => `${projectStateWords(cls)} ${n}`)
                  .join(", ")})`
              : ""}
        {unattached.failure && (
          <RawTexts texts={[readFailureWords(unattached.failure)]} />
        )}
      </div>
    </div>
  );
}

function SubprojectRow({
  s,
  topic,
  expanded,
  onToggle,
  rowKey,
}: {
  s: SubprojectSummary;
  topic: RowTopic;
  expanded: boolean;
  onToggle: () => void;
  rowKey: string;
}) {
  const status = deriveSubprojectStatus(s);
  const folded = foldedReason(s);
  const title = s.title || s.slug;
  const topicWords = rowTopicWords(topic);
  return (
    <RecordRow
      rowKey={rowKey}
      identity={
        <span
          title={sessionsTitle(s.sessions)}
          data-testid="coord-subproject-row-sessions"
        >
          {sessionsText(s.sessions)}
        </span>
      }
      // The label truncates; its title carries the whole of it (R2).
      label={<span title={title}>{title}</span>}
      status={
        <StatusBadge status={status} palette={SUBPROJECT_HEADLINE_PALETTE} />
      }
      reason={status.reason}
      attention={status.attention}
      time={
        <span className="flex flex-wrap items-center gap-x-1.5">
          {/* The Topic column: a topic, "no topic", or `–` when unknown. */}
          <span
            className="font-mono text-xs text-muted-foreground"
            title={topicWords.title}
            data-topic-kind={topic.kind}
            data-testid="coord-subproject-row-topic"
          >
            {topicWords.text}
          </span>
          <RowTime
            at={s.last_activity_at}
            verb="Last activity"
            absent={{
              label: "no activity",
              title: "coord reports no member activity for this subproject.",
            }}
          />
          <RowTime
            at={s.verdict_as_of}
            verb="Verdict computed"
            prefix="verdict "
            absent={{
              label: "no verdict",
              title:
                "coord's reconciler has not computed a verdict for this subproject yet.",
            }}
          />
        </span>
      }
      expanded={expanded}
      onToggle={onToggle}
      data-testid="coord-subproject-row"
    >
      <RecordDetail
        why={
          <>
            <p className="m-0 text-sm text-foreground/85">
              {status.label}
              {status.reason ? ` — ${status.reason}` : ""}
              {s.reasons_count > 1
                ? ` (and ${s.reasons_count - 1} more reason${s.reasons_count === 2 ? "" : "s"})`
                : ""}
            </p>
            {s.goal && (
              <p className="m-0 text-xs text-muted-foreground">
                Goal: {s.goal}
              </p>
            )}
            {folded && (
              <p className="m-0 text-xs text-muted-foreground">
                Listed under All only: {folded}.
              </p>
            )}
          </>
        }
        actions={
          <div className="flex flex-wrap gap-3">
            <Link
              href={`/admin/coord/subprojects/${encodeURIComponent(s.id)}`}
              className="text-xs underline underline-offset-2 hover:text-foreground"
              data-testid="coord-subproject-open"
            >
              Open subproject ↗
            </Link>
            {topic.kind === "topic" && (
              <Link
                href={`/admin/coord/topics/${encodeURIComponent(topic.topic.id)}`}
                className="text-xs underline underline-offset-2 hover:text-foreground"
                data-testid="coord-subproject-open-topic"
              >
                Open topic ↗
              </Link>
            )}
          </div>
        }
        history={
          <p className="m-0 text-xs text-muted-foreground">
            Founded <RowTime at={s.created_at} verb="Founded" /> · updated{" "}
            <RowTime at={s.updated_at} verb="Updated" />
            {s.closed_at ? (
              <>
                {" "}
                · closed <RowTime at={s.closed_at} verb="Closed" />
              </>
            ) : null}{" "}
            · work units {countText(s.work_units.open)} open of{" "}
            {countText(s.work_units.total)}
          </p>
        }
        raw={
          <p className="m-0 font-mono text-[11px] text-muted-foreground break-all">
            id {s.id} · slug {s.slug} · origin {s.origin} · status {s.status}
            {s.root_agent_session_id
              ? ` · root session ${s.root_agent_session_id}`
              : ""}
            {s.merged_into ? ` · merged into ${s.merged_into}` : ""}
          </p>
        }
      />
    </RecordRow>
  );
}
