"use client";

/**
 * One finding: a line that says what was found, and, opened, the note as a
 * document with links to the things it is about.
 */

import { useState } from "react";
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
  onSearch,
}: {
  finding: CoordFindingRow;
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
          {body === "" ? (
            <p className="text-muted-foreground">
              This finding has a title only.
            </p>
          ) : (
            <div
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
          <CopyLink id={id} />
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
  finding,
  ctx,
  showKind,
  onSearch,
}: {
  finding: CoordFindingRow;
  ctx: { expanded: boolean; onToggle: () => void };
  /** Off where every row is of one sort: the same word on each says nothing. */
  showKind: boolean;
  onSearch: (q: string) => void;
}) {
  const status = deriveFindingStatus(finding);
  const title = displayTitle(finding);
  const kind = kindLabel(finding.kind);
  // "operator-notify" only says whom it is for; its sort says more.
  const forYou = finding.topic === OPERATOR_TOPIC;
  const topic = forYou ? (kind ?? "For you") : displayTopic(finding);
  const sort = showKind && !forYou ? kind : null;

  return (
    <RecordRow
      identity={
        <span
          className="max-w-[11rem] truncate"
          title={topic}
          data-finding-kind={finding.kind ?? undefined}
          data-finding-triage={triageOf(finding)}
        >
          {topic || "—"}
        </span>
      }
      label={<span title={title}>{title}</span>}
      status={
        <>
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
      time={<RowTime at={finding.created_at} verb="Written" />}
      attention={status.attention}
      expanded={ctx.expanded}
      onToggle={ctx.onToggle}
      data-testid="coord-finding-row"
    >
      <FindingDetail finding={finding} onSearch={onSearch} />
    </RecordRow>
  );
}
