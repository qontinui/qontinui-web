import type { ReactNode } from "react";

/**
 * A persistent `role="status"` region. Notices render inside it, so the region
 * exists before its text changes (a region mounted together with its text is
 * often not announced). `aria-atomic="false"`: only what changed is announced,
 * not every notice the region holds. `className` spaces the notices; pass
 * `empty:mb-0` so an empty region drops the `space-y` margin-block-end Tailwind
 * v4 gives every non-last child, leaving one gap between its neighbours (a
 * negative margin would remove that gap too).
 */
export function LiveRegion({
  testId,
  className,
  children,
}: {
  testId: string;
  className: string;
  children: ReactNode;
}) {
  return (
    <div
      role="status"
      aria-atomic="false"
      data-testid={testId}
      className={className}
    >
      {children}
    </div>
  );
}
