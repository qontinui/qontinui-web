"use client";

/**
 * One finding: a line that says what was found, and, opened, the note as a
 * document with links to the things it is about.
 */

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { Check, Copy } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  INERT,
  NAVIGATION_ONLY_PROPS,
  RecordDetail,
  RecordRow,
  RowTime,
  StatusBadge,
  absoluteTime,
  relativeTime,
} from "@/components/console";
import { MarkdownView } from "@/components/overview/MarkdownView";
import {
  type CoordFindingRow,
  FINDING_STATUS_PALETTE,
  deriveFindingStatus,
  dossierSlug,
  findingHref,
  retentionSentence,
  triageOf,
  triageSentence,
} from "../_lib/findingStatus";
import {
  OPERATOR_TOPIC,
  aboutLinks,
  displayTitle,
  displayTopic,
  findingMarkdown,
  kindLabel,
  reposOf,
} from "../_lib/findingText";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Longer notes (dossiers) scroll in their own box, as a plan's text does. */
const LONG_TEXT = 6000;

function CopyLink({ id }: { id: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const Icon = state === "copied" ? Check : Copy;
  return (
    <Button
      {...NAVIGATION_ONLY_PROPS}
      type="button"
      size="sm"
      variant="outline"
      data-testid={`coord-finding-copy-${id}`}
      onClick={() => {
        const url = `${window.location.origin}${findingHref(id)}`;
        if (!navigator.clipboard) {
          setState("failed");
          return;
        }
        navigator.clipboard.writeText(url).then(
          () => setState("copied"),
          () => setState("failed")
        );
      }}
    >
      <Icon className="size-3.5" aria-hidden />
      <span role="status">
        {state === "copied"
          ? "Link copied"
          : state === "failed"
            ? "Could not copy"
            : "Copy link"}
      </span>
    </Button>
  );
}

function FindingDetail({
  finding,
  others,
  onSearch,
}: {
  finding: CoordFindingRow;
  /** The choice between findings with this title; none for a single one. */
  others?: ReactNode;
  onSearch: (q: string) => void;
}) {
  const id = finding.finding_id;
  const body = (finding.body ?? "").trim();
  const title = displayTitle(finding);
  const slug = dossierSlug(finding);
  const links = aboutLinks(finding, slug);
  const more = [displayTopic(finding), ...reposOf([finding])].filter(
    (name) => name !== "" && name !== OPERATOR_TOPIC
  );
  const author = (finding.author_session ?? "").trim();
  const long = body.length > LONG_TEXT;

  return (
    <RecordDetail
      data-testid={`coord-finding-detail-${id}`}
      why={
        <div className="max-w-[80ch] space-y-3">
          {/* The line above is cut on most rows; the whole title is here. */}
          <p className="font-medium [overflow-wrap:anywhere]">{title}</p>
          {others}
          {body === "" ? (
            <p className="text-muted-foreground">
              This finding has a title only.
            </p>
          ) : (
            <div
              // Another finding of the group starts at its own top.
              key={id}
              className={
                long
                  ? "max-h-[60vh] overflow-y-auto rounded-md border border-border bg-background/40 px-4 py-3"
                  : undefined
              }
              {...(long
                ? {
                    tabIndex: 0,
                    role: "region",
                    "aria-label": `Text: ${title}`,
                  }
                : {})}
              data-testid={`coord-finding-text-${id}`}
            >
              <MarkdownView
                className="prose-sm [overflow-wrap:anywhere] prose-p:text-sm prose-li:text-sm"
                headingOffset={2}
                liveBlocks={false}
              >
                {findingMarkdown(body)}
              </MarkdownView>
            </div>
          )}
        </div>
      }
      problems={
        links.length > 0 ? (
          <div data-testid={`coord-finding-about-${id}`}>
            <p className="text-xs text-muted-foreground">It is about</p>
            <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
              {links.map((link) => (
                <li key={link.key} className="min-w-0 [overflow-wrap:anywhere]">
                  {link.external ? (
                    <a
                      className="underline underline-offset-2"
                      href={link.href}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {link.label}
                    </a>
                  ) : (
                    <Link
                      className="underline underline-offset-2"
                      href={link.href}
                    >
                      {link.label}
                    </Link>
                  )}
                </li>
              ))}
            </ul>
          </div>
        ) : null
      }
      actions={
        <div className="flex flex-wrap items-center gap-2">
          {more.map((name) => (
            <Button
              {...NAVIGATION_ONLY_PROPS}
              key={name}
              type="button"
              size="sm"
              variant="outline"
              className="h-auto max-w-full whitespace-normal text-left [overflow-wrap:anywhere]"
              onClick={() => onSearch(name)}
            >
              More about {name}
            </Button>
          ))}
          {UUID_RE.test(author) && (
            <Button asChild size="sm" variant="outline">
              <Link href={`/sessions/${author}`}>Session that wrote it</Link>
            </Button>
          )}
          <CopyLink key={id} id={id} />
        </div>
      }
      history={
        <p
          className="text-xs text-muted-foreground"
          data-testid={`coord-finding-retention-${id}`}
        >
          Written{" "}
          {relativeTime(finding.created_at, { absent: "at an unknown time" })}.
          Nothing records whether it still holds. {retentionSentence(finding)}{" "}
          {triageSentence(finding)}
        </p>
      }
      raw={
        <p className="font-mono text-[11px] text-muted-foreground [overflow-wrap:anywhere]">
          <span className="select-all" data-testid={`coord-finding-id-${id}`}>
            {id}
          </span>
          {author !== "" && !UUID_RE.test(author) ? <> · {author}</> : null}
          {(finding.resource_keys ?? []).length > 0 ? (
            <> · {(finding.resource_keys ?? []).join(" ")}</>
          ) : null}
        </p>
      }
    />
  );
}

export function FindingRow({
  finding: lead,
  members = [lead],
  openId = null,
  ctx,
  showKind,
  onSearch,
}: {
  finding: CoordFindingRow;
  /** Every finding with this title, newest first; the row stands for all. */
  members?: readonly CoordFindingRow[];
  /** The finding that is open, by id: one of the members, or another row's. */
  openId?: string | null;
  ctx: { expanded: boolean; onToggle: () => void };
  /** Off where every row is of one sort: the same word on each says nothing. */
  showKind: boolean;
  onSearch: (q: string) => void;
}) {
  const [chosen, setChosen] = useState<string | null>(null);
  const finding =
    [chosen, openId]
      .map((id) => members.find((m) => m.finding_id === id))
      .find((m) => m !== undefined) ?? lead;
  const status = deriveFindingStatus(lead);
  const title = displayTitle(lead);
  const kind = kindLabel(lead.kind);
  // "operator-notify" only says whom it is for; its sort says more.
  const forYou = lead.topic === OPERATOR_TOPIC;
  const topic = forYou ? "" : displayTopic(lead);
  const sort = showKind || forYou ? kind : null;

  return (
    <RecordRow
      label={
        <span
          title={title}
          data-finding-kind={lead.kind ?? undefined}
          data-finding-triage={triageOf(lead)}
        >
          {title}
        </span>
      }
      status={
        <>
          {members.length > 1 && (
            <Badge
              variant="outline"
              className={`shrink-0 text-[11px] ${INERT}`}
              title={`${members.length} shown here have this title`}
              data-testid="coord-finding-times"
            >
              {members.length} times
            </Badge>
          )}
          {topic !== "" && (
            <span
              className="max-w-[11rem] truncate text-xs text-muted-foreground"
              title={`Subject: ${topic}`}
            >
              {topic}
            </span>
          )}
          {sort !== null && (
            <Badge
              variant="outline"
              className={`shrink-0 text-[11px] ${INERT}`}
            >
              {sort}
            </Badge>
          )}
          {/* Every live finding is kept two weeks: said only when it is not. */}
          {(status.kind === "expired" || status.kind === "unknown") && (
            <StatusBadge status={status} palette={FINDING_STATUS_PALETTE} />
          )}
        </>
      }
      time={<RowTime at={lead.created_at} verb="Written" prefix="written " />}
      attention={status.attention}
      expanded={ctx.expanded}
      onToggle={ctx.onToggle}
      data-testid="coord-finding-row"
    >
      <FindingDetail
        finding={finding}
        onSearch={onSearch}
        others={
          members.length > 1 && (
            <div
              className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"
              role="group"
              aria-label="Findings with this title"
              data-testid="coord-finding-members"
            >
              {members.length} shown here with this title:
              {members.map((m) => (
                <Button
                  {...NAVIGATION_ONLY_PROPS}
                  key={m.finding_id}
                  type="button"
                  size="sm"
                  variant={
                    m.finding_id === finding.finding_id ? "secondary" : "ghost"
                  }
                  className="h-auto px-2 py-1 text-xs"
                  aria-pressed={m.finding_id === finding.finding_id}
                  onClick={() => setChosen(m.finding_id)}
                >
                  {absoluteTime(m.created_at)}
                </Button>
              ))}
            </div>
          )
        }
      />
    </RecordRow>
  );
}
