/**
 * Markdown as the overview renders it: GitHub-flavoured (tables matter —
 * delivery plans are mostly tables), headings in the overview's serif.
 *
 * Overview content is authored by people and agents other than the reader,
 * so two things are deliberate:
 * - NO `rehype-raw`: raw HTML in a document is an injection vector;
 *   react-markdown escapes HTML by default. Keep it that way.
 * - Images from other sites are not loaded. An embedded remote image would
 *   tell its host who read the document and when; it is shown as a link
 *   the reader can choose to open instead.
 *
 * Live blocks (plan
 * `2026-11-07-interactive-stakeholder-reports-in-the-project-overview` D2): a
 * fenced code block whose language names a block — ` ```report-scorecard `,
 * ` ```overview-kpi forecast-finish ` — renders that block's first-party
 * component (`blocks/registry.ts`) in place of the code. Every other fence
 * renders exactly as it always has. A block takes only its own validated
 * settings from the document, never a URL, HTML or script, so blocks add no
 * raw HTML path either. Page history turns blocks off (`liveBlocks={false}`),
 * so a past version shows its block fences as the source that was written.
 */

import React, { useMemo } from "react";
import Link from "next/link";
import ReactMarkdown, {
  type Components,
  type ExtraProps,
} from "react-markdown";
import remarkGfm from "remark-gfm";
import { cn } from "@/lib/utils";
import { LiveBlock } from "./blocks/LiveBlock";
import { ReportSourceBoundary } from "./blocks/ReportContext";
import { isBlockName } from "./blocks/registry";
import { SharedReadsBoundary } from "./editing/sharedReads";
import { rebaseOverviewHref } from "./sections";
import { useOverviewBasePath } from "./view-context";
import { remarkWikiLinks, type WikiLinkOptions } from "./wiki-links";

type HeadingTag = "h1" | "h2" | "h3" | "h4" | "h5" | "h6";

type HastElement = NonNullable<ExtraProps["node"]>;

/**
 * The live block a `<pre>` holds, or null: a fenced code block whose language
 * names one. The language is the code element's `language-*` class; the rest
 * of the fence's first line is its `data.meta` (Phase 9's
 * ` ```overview-kpi forecast-finish `); the body is its text.
 */
export function blockInPre(
  node: HastElement | undefined
): { name: string; meta: string | null; body: string } | null {
  const code = node?.children.find(
    (child): child is HastElement =>
      child.type === "element" && child.tagName === "code"
  );
  if (!code) return null;
  const classes = code.properties?.className;
  const language = (Array.isArray(classes) ? classes : [])
    .map(String)
    .find((name) => name.startsWith("language-"))
    ?.slice("language-".length);
  if (!language || !isBlockName(language)) return null;
  const meta = (code.data as { meta?: unknown } | undefined)?.meta;
  return {
    name: language,
    meta: typeof meta === "string" ? meta : null,
    body: code.children
      .map((child) => (child.type === "text" ? child.value : ""))
      .join(""),
  };
}

/** Same-origin (relative) sources only; anything with a scheme or a
 *  protocol-relative `//host` is remote. */
export function isLocalImageSrc(src: string | undefined): boolean {
  if (!src) return false;
  return !/^[a-z][a-z0-9+.-]*:/i.test(src) && !src.startsWith("//");
}

/** A link in a document. One a writer typed as `/overview/...` opens that page
 *  in the overview the reader is in. */
const MarkdownLink: Components["a"] = ({
  href,
  children,
  node: _node,
  ...rest
}) => {
  const basePath = useOverviewBasePath();
  // An in-app link navigates within the app instead of reloading it.
  if (
    typeof href === "string" &&
    href.startsWith("/") &&
    !href.startsWith("//")
  ) {
    return (
      <Link href={rebaseOverviewHref(href, basePath)} {...rest}>
        {children}
      </Link>
    );
  }
  return (
    <a href={href} {...rest}>
      {children}
    </a>
  );
};

/** The overview's own links, tables and images. With no `pre` here,
 *  react-markdown renders every fence as the code it is. */
const components: Components = {
  a: MarkdownLink,
  // A table wider than the page scrolls by itself, leaving the text around it
  // at the page's width. Delivery plans are mostly tables, and many columns
  // don't fit a phone.
  table: ({ node: _node, ...rest }) => (
    <div className="overflow-x-auto">
      <table {...rest} />
    </div>
  ),
  img: ({ src, alt }) => {
    const href = typeof src === "string" ? src : undefined;
    // react-markdown's URL filter has already emptied unsafe sources
    // (`javascript:`, `data:`), so there may be nothing safe to link to.
    if (!href) return <span>{alt ? `[Image: ${alt}]` : "[Image]"}</span>;
    if (isLocalImageSrc(href)) {
      // eslint-disable-next-line @next/next/no-img-element -- markdown content, sizes unknown
      return <img src={href} alt={alt ?? ""} />;
    }
    return (
      <a href={href} target="_blank" rel="noopener noreferrer nofollow">
        {alt ? `Image: ${alt}` : "External image"}
      </a>
    );
  },
};

/** The same, with live blocks on. */
const componentsWithBlocks: Components = {
  ...components,
  // A fence naming a live block renders the block; any other `<pre>` renders
  // as react-markdown's own would.
  pre: ({ node, ...rest }) => {
    const block = blockInPre(node);
    if (block) return <LiveBlock {...block} />;
    return <pre {...rest} />;
  },
};

/**
 * Heading components per offset, built once. React compares element types by
 * reference, so rebuilding these per render would remount every heading in the
 * document — losing focus and jumping the scroll anchor on the very
 * interaction ("Read all of it") that reveals more of it.
 */
const shiftedByOffset = new Map<number, Components>();

function shiftedHeadings(offset: number): Components {
  const cached = shiftedByOffset.get(offset);
  if (cached) return cached;
  const built = Object.fromEntries(
    ([1, 2, 3, 4, 5] as const).map((level) => {
      const tag = `h${Math.min(level + offset, 6)}` as HeadingTag;
      const Shifted = ({ children }: { children?: React.ReactNode }) =>
        React.createElement(tag, null, children);
      Shifted.displayName = `ShiftedH${level}`;
      return [`h${level}`, Shifted];
    })
  ) as Components;
  shiftedByOffset.set(offset, built);
  return built;
}

export function MarkdownView({
  children,
  className,
  headingOffset = 0,
  wikiLinks,
  liveBlocks = true,
}: {
  children: string;
  className?: string;
  /**
   * Render a fence that names a live block as that block (the default).
   * False renders every fence as the code it is: page history shows a past
   * version as it was written, and a live block there would show today's
   * data inside it, and repeat the UI Bridge ids of the page's own blocks.
   */
  liveBlocks?: boolean;
  /**
   * Render `[[Page Title]]` as links to wiki pages: to the page when it
   * exists, and otherwise to write it (or as plain text for a reader who
   * cannot). Omitted, `[[…]]` is shown as written.
   */
  wikiLinks?: WikiLinkOptions;
  /**
   * Push the document's own heading levels down by this much, so an embedded
   * document's `##` sits under the page's heading for it instead of
   * out-ranking it. Screen readers and the document outline both read the
   * result as one hierarchy rather than two interleaved ones.
   */
  headingOffset?: number;
}) {
  const shifted =
    headingOffset > 0 ? shiftedHeadings(headingOffset) : undefined;
  const basePath = useOverviewBasePath();
  const remarkPlugins = useMemo(
    () =>
      wikiLinks
        ? [remarkGfm, remarkWikiLinks(wikiLinks, basePath)]
        : [remarkGfm],
    [wikiLinks, basePath]
  );
  return (
    <div
      className={cn(
        "prose prose-invert max-w-none",
        "prose-p:text-[15px] prose-p:leading-[1.7] prose-li:text-[15px] prose-li:leading-[1.7]",
        "prose-headings:font-[family-name:var(--font-overview-serif)] prose-headings:font-medium prose-headings:tracking-[-0.005em]",
        "prose-h1:text-2xl prose-h2:text-xl prose-h3:text-lg prose-h4:text-[1.05rem] prose-h5:text-base prose-h6:text-base",
        "prose-h4:mt-6 prose-h4:mb-1.5 prose-h5:mt-5 prose-h5:mb-1 prose-h6:mt-4 prose-h6:mb-1",
        "prose-h5:text-foreground prose-h6:text-foreground",
        "prose-a:text-primary prose-a:no-underline hover:prose-a:underline",
        // A wiki link to a page nobody has written: dashed, so it reads as
        // "not there yet" by shape as well as colour.
        "[&_[data-wiki-link=missing]]:underline [&_[data-wiki-link=missing]]:decoration-dashed [&_[data-wiki-link=missing]]:underline-offset-4",
        "prose-table:text-sm prose-th:text-left prose-th:font-medium",
        "prose-strong:text-foreground prose-code:before:content-none prose-code:after:content-none",
        className
      )}
    >
      {/* One report source per document: every block naming the same
          report shares one read of it (`blocks/ReportContext.tsx`). And the
          blocks share every other read too: N blocks make one read per
          distinct request (`editing/sharedReads.tsx`). */}
      <SharedReadsBoundary>
        <ReportSourceBoundary>
          <ReactMarkdown
            remarkPlugins={remarkPlugins}
            components={{
              ...(liveBlocks ? componentsWithBlocks : components),
              ...shifted,
            }}
          >
            {children}
          </ReactMarkdown>
        </ReportSourceBoundary>
      </SharedReadsBoundary>
    </div>
  );
}
