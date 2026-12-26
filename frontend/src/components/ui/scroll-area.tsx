"use client";

import * as React from "react";
import * as ScrollAreaPrimitive from "@radix-ui/react-scroll-area";

import { cn } from "@/lib/utils";

/** How a row shortens a text: Tailwind's `truncate` and `line-clamp-*`. */
const SHORTENED = '[class*="truncate"], [class*="line-clamp"]';

/**
 * A scrolling pane. Its content is laid out at the pane's width: a text marked
 * `truncate` ends in "…", other text wraps, and what cannot get narrower (a wide
 * table, a strip of pictures) can be scrolled to sideways. So nothing in the pane
 * is out of reach.
 *
 * Radix wraps the children in a `display: table` div that grows to its widest
 * child, which pushed the end of every row out of the pane. `[&>div]:!block`
 * takes that growth away.
 *
 * While the pointer is on a shortened text, the text carries the whole of itself
 * as its `title`, unless it has a `title` of its own. What the `title` of a parent
 * says is kept below it.
 */
function ScrollArea({
  className,
  children,
  ...props
}: React.ComponentProps<typeof ScrollAreaPrimitive.Root>) {
  const offered = React.useRef<{
    text: HTMLElement;
    watch: MutationObserver;
  } | null>(null);
  const takeBack = (seen: MutationRecord[] = []) => {
    const last = offered.current;
    offered.current = null;
    if (!last) return;
    const changes = [...seen, ...last.watch.takeRecords()];
    last.watch.disconnect();
    // Only what was written here: a `title` that React has set since stays.
    if (!changes.some((c) => c.type === "attributes" && c.target === last.text))
      last.text.removeAttribute("title");
  };
  const offerWholeText = (
    target: EventTarget | null,
    seen?: MutationRecord[]
  ) => {
    const text =
      target instanceof Element ? target.closest<HTMLElement>(SHORTENED) : null;
    takeBack(seen);
    if (!text || text.title) return;
    if (
      text.scrollWidth <= text.clientWidth &&
      text.scrollHeight <= text.clientHeight
    )
      return;
    const whole = text.textContent ?? "";
    // The browser shows the nearest title only, so this one would hide it.
    const around = text.parentElement?.closest<HTMLElement>("[title]")?.title;
    if (around?.includes(whole)) return;
    text.title = around ? `${whole}\n${around}` : whole;
    // The text can change while the pointer rests on it, and no event says so.
    const watch = new MutationObserver((seen) => offerWholeText(text, seen));
    watch.observe(text, {
      attributeFilter: ["title"],
      characterData: true,
      childList: true,
      subtree: true,
    });
    offered.current = { text, watch };
  };

  return (
    <ScrollAreaPrimitive.Root
      data-slot="scroll-area"
      className={cn("relative overflow-hidden flex flex-col", className)}
      {...props}
    >
      <ScrollAreaPrimitive.Viewport
        data-slot="scroll-area-viewport"
        className="!overflow-auto [&>div]:!block [&>div]:break-words flex-1 min-h-0 w-full rounded-[inherit] focus-visible:ring-ring/50 transition-[color,box-shadow] outline-none focus-visible:ring-[3px] focus-visible:outline-1"
        onMouseOver={(event) => offerWholeText(event.target)}
        onMouseLeave={() => offerWholeText(null)}
      >
        {children}
      </ScrollAreaPrimitive.Viewport>
      <ScrollBar />
      <ScrollBar orientation="horizontal" />
      <ScrollAreaPrimitive.Corner />
    </ScrollAreaPrimitive.Root>
  );
}

function ScrollBar({
  className,
  orientation = "vertical",
  ...props
}: React.ComponentProps<typeof ScrollAreaPrimitive.ScrollAreaScrollbar>) {
  return (
    <ScrollAreaPrimitive.ScrollAreaScrollbar
      data-slot="scroll-area-scrollbar"
      orientation={orientation}
      className={cn(
        "flex touch-none p-px transition-colors select-none",
        orientation === "vertical" &&
          "h-full w-2.5 border-l border-l-transparent",
        orientation === "horizontal" &&
          "h-2.5 flex-col border-t border-t-transparent",
        className
      )}
      {...props}
    >
      <ScrollAreaPrimitive.ScrollAreaThumb
        data-slot="scroll-area-thumb"
        className="bg-border-strong hover:bg-border-interactive relative flex-1 rounded-full"
      />
    </ScrollAreaPrimitive.ScrollAreaScrollbar>
  );
}

export { ScrollArea, ScrollBar };
