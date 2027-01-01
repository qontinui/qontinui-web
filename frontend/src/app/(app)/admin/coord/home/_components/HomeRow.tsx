"use client";

/**
 * The console's record row as Home draws it for the operator. On a phone the
 * shared row keeps everything on one line, so its badge and time leave the
 * title a few letters or none. Here the title comes first, on up to two lines
 * of its own, with the rest below it. From `sm` up, and while presenting, it
 * is the shared row as it is.
 */

import type { ComponentProps } from "react";
import { RecordRow } from "@/components/console";
import { usePresentationMode } from "@/components/presentation";

const PHONE_ROW = [
  "max-sm:[&>[data-console-row]]:flex-wrap",
  "max-sm:[&>[data-console-row]]:gap-y-1",
  "max-sm:[&>[data-console-row]>span.grow]:order-first",
  "max-sm:[&>[data-console-row]>span.grow]:basis-full",
  "max-sm:[&>[data-console-row]>span.grow]:whitespace-normal",
  "max-sm:[&>[data-console-row]>span.grow]:line-clamp-2",
].join(" ");

export function HomeRow(props: ComponentProps<typeof RecordRow>) {
  const { presenting } = usePresentationMode();
  return (
    <RecordRow {...props} className={presenting ? undefined : PHONE_ROW} />
  );
}
