"use client";

/** Small parts that the sections of a plan's page share. */

import { useEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { githubPrUrl } from "@/components/admin/coord/subprojects/subprojectStatus";
import { pullRequestWords } from "./pullRequests";

/** How many more lines one press shows. */
const STEP = 20;

/**
 * The first lines of a list, and a button for more of them. One line alone is
 * never folded away: the button would take its place.
 */
export function useShown<T>(items: readonly T[], first: number, what: string) {
  const [extra, setExtra] = useState(0);
  const most = first + extra;
  const shown = items.slice(0, items.length <= most + 1 ? undefined : most);
  const rest = items.length - shown.length;
  // The last press takes the button away. Then the first new line is where
  // somebody at a keyboard goes on. The list stands directly before `more`.
  const showMore = (button: HTMLElement) => {
    const list = button.parentElement?.previousElementSibling;
    flushSync(() => setExtra(extra + STEP));
    if (button.isConnected) return;
    const line = list?.children[shown.length] as HTMLElement | undefined;
    if (line === undefined) return;
    const inside = line.matches("a, button")
      ? line
      : line.querySelector<HTMLElement>("a, button, [tabindex]");
    // A line of text alone takes the focus itself.
    if (inside === null) line.tabIndex = -1;
    (inside ?? line).focus();
  };
  const more =
    rest > 0 ? (
      <div className="flex items-center gap-3">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={(e) => showMore(e.currentTarget)}
          // Several lists of a page can have this button.
          aria-label={`Show ${Math.min(rest, STEP)} more ${what}`}
        >
          Show {Math.min(rest, STEP)} more
        </Button>
        <span className="text-xs text-muted-foreground">
          {shown.length} of {items.length} {what} shown
        </span>
      </div>
    ) : null;
  return { shown, more };
}

export function SectionHead({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
      <h3
        id={id}
        className="text-sm font-semibold uppercase tracking-wider text-muted-foreground"
      >
        {title}
      </h3>
      {children}
    </div>
  );
}

/** A press that opens something in place, or a link that reads as one. */
export function TextButton({
  onClick,
  expanded,
  label,
  children,
  "data-testid": testId,
}: {
  onClick: () => void;
  expanded?: boolean;
  /** Its name, where several on a page read the same. */
  label?: string;
  children: ReactNode;
  "data-testid"?: string;
}) {
  return (
    <Button
      type="button"
      variant="link"
      className="h-auto min-h-6 whitespace-normal p-0 text-left text-xs text-muted-foreground underline hover:text-foreground"
      aria-expanded={expanded}
      aria-label={label}
      onClick={onClick}
      data-testid={testId}
    >
      {children}
    </Button>
  );
}

/** So much of a text tells its button from the others. */
const NAMED_BY = 40;

/** A link in small print that a finger still meets. */
export const LOW_LINK =
  "inline-flex min-h-6 items-center underline underline-offset-2";

/** Text that may take a few lines. A press shows the rest when it is cut. */
export function Clamped({
  text,
  clamp,
  className,
  as: Tag = "p",
  "data-testid": testId,
}: {
  text: string;
  /** The classes that cut it. */
  clamp: string;
  className: string;
  as?: "p" | "h2";
  "data-testid"?: string;
}) {
  const ref = useRef<HTMLParagraphElement & HTMLHeadingElement>(null);
  const [open, setOpen] = useState(false);
  const [cut, setCut] = useState(false);
  useEffect(() => {
    const node = ref.current;
    if (node === null || open) return;
    const measure = () => setCut(node.scrollHeight > node.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [text, open]);
  const words = open ? "Show less" : "Show all of it";
  return (
    <div className="min-w-0">
      <Tag
        ref={ref}
        className={open ? className : `${className} ${clamp}`}
        data-testid={testId}
      >
        {text}
      </Tag>
      {(cut || open) && (
        <TextButton
          expanded={open}
          label={`${words}: ${text.slice(0, NAMED_BY)}`}
          onClick={() => setOpen(!open)}
        >
          {words}
        </TextButton>
      )}
    </div>
  );
}

/** The reason of a check can be a page of JSON. */
const MOST_RAW = 600;

/** Coord's own names, last in an opened line and at most three lines high. */
export function RawNames({ children }: { children: string }) {
  // The rest of a long one is one press away.
  if (children.length > MOST_RAW) return <RawTexts texts={[children]} />;
  return (
    <p
      className="m-0 line-clamp-3 break-all font-mono text-[11px] text-muted-foreground"
      title={children}
    >
      {children}
    </p>
  );
}

/** Coord's own texts as they are, for somebody who looks for the cause. */
export function RawTexts({ texts }: { texts: readonly string[] }) {
  if (texts.length === 0) return null;
  return (
    <details className="text-xs text-muted-foreground" data-testid="coord-raw">
      <summary className="cursor-pointer">Details</summary>
      <div className="mt-1 max-h-60 space-y-1.5 overflow-y-auto">
        {texts.map((text) => (
          <p
            key={text}
            className="m-0 whitespace-pre-wrap font-mono text-[11px] [overflow-wrap:anywhere]"
          >
            {text}
          </p>
        ))}
      </div>
    </details>
  );
}

export function PullRequestLink({
  repo,
  number,
  commit = null,
}: {
  repo: string;
  number: number | null;
  /** The commit, when it landed without a pull request. */
  commit?: string | null;
}) {
  const words = pullRequestWords({ repo, number });
  const href =
    number !== null
      ? githubPrUrl(`${repo}#${number}`)
      : commit !== null && /^[\w.-]+\/[\w.-]+$/.test(repo)
        ? `https://github.com/${repo}/commit/${encodeURIComponent(commit)}`
        : null;
  if (href === null) return <>{words}</>;
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="underline underline-offset-2"
    >
      {words}
    </a>
  );
}

export function SessionLink({ id, name }: { id: string; name: string }) {
  return (
    <Link
      href={`/sessions/${encodeURIComponent(id)}`}
      className="font-medium underline underline-offset-2"
    >
      {name}
    </Link>
  );
}

/**
 * What stands beside a name, for a row too narrow for the reason slot of
 * `RecordRow`, which shows from 45rem.
 */
export function NarrowReason({ children }: { children: ReactNode }) {
  return (
    <span className="min-w-0 text-xs text-muted-foreground [overflow-wrap:anywhere] @min-[45rem]/record-row:hidden">
      {children}
    </span>
  );
}
