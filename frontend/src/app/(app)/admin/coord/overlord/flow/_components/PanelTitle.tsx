import type { ReactNode } from "react";

/** The heading of a panel as it is written: the panel itself puts it in capitals. */
export function PanelTitle({ children }: { children: ReactNode }) {
  return <span className="normal-case tracking-normal">{children}</span>;
}
