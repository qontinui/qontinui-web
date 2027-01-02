import type { ReactNode } from "react";

/** One labelled part of an opened line. */
export function Fact({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <section className="grid gap-x-4 @[36rem]/opened:grid-cols-[7rem_minmax(0,1fr)]">
      <h3 className="mt-0.5 text-xs font-normal text-muted-foreground">
        {label}
      </h3>
      <div className="max-w-prose min-w-0 space-y-1 break-words">
        {children}
      </div>
    </section>
  );
}
