"use client";

import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";

import { LoadFailureWithRetry } from "@/components/overview/LoadFailureWithRetry";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import type { PageRead } from "@/hooks/useTesting";

interface PagedListProps<T> {
  /** The heading, which takes the focus after "Try again" and "Clear". */
  title: string;
  /** What could not be loaded, e.g. "the runs". */
  what: string;
  read: PageRead<T>;
  /** For a caller that moves the focus to the heading itself. */
  headingRef?: RefObject<HTMLHeadingElement | null>;
  /** The page that is asked for, counted from 1. */
  page: number;
  onPageChange: (page: number) => void;
  /** Buttons beside the heading. */
  actions?: ReactNode;
  filters: ReactNode;
  /** Whether a filter or a search is set. */
  isFiltered: boolean;
  /** Takes them back, and returns to page 1. */
  onClear: () => void;
  clearLabel?: string;
  /** Said when nothing fits the filters. */
  nothingFits: ReactNode;
  /** Said when there is nothing at all. */
  nothing: ReactNode;
  children: (items: T[]) => ReactNode;
}

/**
 * A list that is read page by page. Its filters and page buttons stay whatever
 * happens to the rows:
 *
 * - while another page or filter is read, the last rows stay;
 * - when that fails, the message takes their place;
 * - when the rows on screen are read again and that fails, it stands above them;
 * - a later page without a row gives way to the last page that has one.
 *
 * The caller starts it anew for another project (`key`).
 */
export function PagedList<T>({
  title,
  what,
  read,
  headingRef: givenRef,
  page,
  onPageChange,
  actions,
  filters,
  isFiltered,
  onClear,
  clearLabel = "Clear the filters",
  nothingFits,
  nothing,
  children,
}: PagedListProps<T>) {
  const ownRef = useRef<HTMLHeadingElement>(null);
  const headingRef = givenRef ?? ownRef;
  const { data, last, failure } = read;

  const isPastTheEnd = data?.items.length === 0 && page > 1;
  const lastPage = Math.max(1, Math.min(data?.total_pages ?? 1, page - 1));
  useEffect(() => {
    if (isPastTheEnd) onPageChange(lastPage);
  }, [isPastTheEnd, lastPage, onPageChange]);

  const clear = () => {
    onClear();
    // The button goes with the message it stands under.
    headingRef.current?.focus();
  };

  const body = () => {
    if (data === undefined && failure !== null) return null;
    // An empty answer says nothing about the page that is read now.
    const isEmpty = last?.items.length === 0;
    if (!last || isPastTheEnd || (isEmpty && data === undefined)) {
      return (
        <p role="status" className="py-12 text-center text-text-muted">
          Loading…
        </p>
      );
    }
    if (!isEmpty) return children(last.items);
    return (
      <div role="status" className="py-12 text-center text-text-muted">
        {isFiltered ? nothingFits : nothing}
        {isFiltered && (
          <div className="mt-3">
            <Button variant="outline" size="sm" onClick={clear}>
              {clearLabel}
            </Button>
          </div>
        )}
      </div>
    );
  };

  const totalPages = Math.max(last?.total_pages ?? 1, page);

  return (
    <Card className="bg-surface-raised/50 border-border-subtle/50">
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2
            ref={headingRef}
            tabIndex={-1}
            className="text-xl font-semibold leading-none"
          >
            {title}
          </h2>
          {actions}
        </div>
        <div className="mt-3">{filters}</div>
      </CardHeader>
      <CardContent className="space-y-4">
        <LoadFailureWithRetry
          what={what}
          read={read}
          focusAfterwards={headingRef}
        />
        <div aria-busy={data === undefined && failure === null}>{body()}</div>
        {totalPages > 1 && (
          <nav
            aria-label="Pages"
            className="flex items-center justify-between gap-3"
          >
            <span className="text-sm text-text-muted">
              Page {page} of {totalPages}
            </span>
            <span className="flex items-center gap-2">
              <PageButton
                isOff={page <= 1}
                onClick={() => onPageChange(page - 1)}
              >
                <ChevronLeft className="w-4 h-4" />
                Previous
              </PageButton>
              <PageButton
                isOff={page >= totalPages}
                onClick={() => onPageChange(page + 1)}
              >
                Next
                <ChevronRight className="w-4 h-4" />
              </PageButton>
            </span>
          </nav>
        )}
      </CardContent>
    </Card>
  );
}

function PageButton({
  isOff,
  onClick,
  children,
}: {
  isOff: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Button
      size="sm"
      variant="outline"
      className="aria-disabled:cursor-default aria-disabled:opacity-50"
      // Not `disabled`: at the last page the browser would take the focus away.
      aria-disabled={isOff}
      onClick={isOff ? undefined : onClick}
    >
      {children}
    </Button>
  );
}
