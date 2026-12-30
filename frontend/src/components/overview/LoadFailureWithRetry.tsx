"use client";

import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/button";
import type { QueryRead } from "@/hooks/use-query-read";
import { cn } from "@/lib/utils";

import { LoadFailure } from "./LoadFailure";

interface LoadFailureWithRetryProps {
  /** What could not be loaded, e.g. "your projects". */
  what: string;
  /** The read, as `useQueryRead` returns it. */
  read: Pick<QueryRead<unknown>, "failure" | "isRetrying" | "retry">;
  /**
   * Where the focus goes when the message goes and its button had the focus:
   * the heading of what has come. It may appear together with what was read.
   */
  focusAfterwards: RefObject<HTMLElement | null>;
  /** Said of a 403 where the sentence of `LoadFailure` does not fit. */
  forbidden?: string;
  /** As in `LoadFailure`. */
  announce?: boolean;
  uiBridgeId?: string;
  className?: string;
}

/**
 * Says what could not be read and why, and offers to read it again. It renders
 * nothing while there is no failure, so it can stand above what stays on
 * screen when a later read fails.
 */
export function LoadFailureWithRetry({
  what,
  read,
  focusAfterwards,
  forbidden,
  announce,
  uiBridgeId,
  className,
}: LoadFailureWithRetryProps) {
  /** The failure that was on screen when the button was pressed. */
  const [pressedAt, setPressedAt] = useState<Error | null>(null);
  const [announcement, setAnnouncement] = useState(0);
  const { failure } = read;

  // The read that was pressed for has ended. If it failed the same way the text
  // is the same, and a screen reader hears only an alert that is new. Reads that
  // repeat by themselves stay silent.
  if (pressedAt !== null && failure !== pressedAt) {
    setPressedAt(null);
    if (failure !== null) setAnnouncement(announcement + 1);
  }

  if (failure === null) return null;

  return (
    <div className={className}>
      <LoadFailure
        what={what}
        message={failure.message}
        forbidden={forbidden}
        announce={announce}
        announcement={announcement}
        uiBridgeId={uiBridgeId}
      />
      <RetryButton
        isRetrying={read.isRetrying}
        retry={() => {
          setPressedAt(failure);
          read.retry();
        }}
        focusAfterwards={focusAfterwards}
      />
    </div>
  );
}

function passFocusOn(
  button: HTMLButtonElement,
  focusAfterwards: RefObject<HTMLElement | null>
) {
  // What has come is in the page only when React has finished this change.
  queueMicrotask(() => {
    const target = focusAfterwards.current;
    if (target === null || button.isConnected) return;
    if (document.activeElement !== document.body) return;
    if (!target.hasAttribute("tabindex")) target.tabIndex = -1;
    target.focus();
  });
}

function RetryButton({
  isRetrying,
  retry,
  focusAfterwards,
}: Pick<QueryRead<unknown>, "isRetrying" | "retry"> &
  Pick<LoadFailureWithRetryProps, "focusAfterwards">) {
  const buttonRef = useRef<HTMLButtonElement>(null);

  // The cleanup runs just before the button leaves the page. Without it the
  // focus would fall to the body, and the keyboard would start at the top.
  useLayoutEffect(() => {
    const button = buttonRef.current;
    return () => {
      if (button !== null && document.activeElement === button)
        passFocusOn(button, focusAfterwards);
    };
  }, [focusAfterwards]);

  return (
    <Button
      ref={buttonRef}
      variant="outline"
      size="sm"
      className="mt-3 aria-disabled:cursor-default aria-disabled:opacity-50"
      onClick={isRetrying ? undefined : retry}
      // Not `disabled`: a browser may take the focus from a disabled button.
      aria-disabled={isRetrying}
    >
      <RefreshCw className={cn("w-4 h-4 mr-2", isRetrying && "animate-spin")} />
      {isRetrying ? "Trying again…" : "Try again"}
    </Button>
  );
}
