import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import type { Piece } from "../_lib/changedWords";
import type { Part } from "../_lib/entryParts";

export function Pieces({ pieces }: { pieces: readonly Piece[] }) {
  return pieces.map(({ text, mark }, i) =>
    mark === "gone" ? (
      <del key={i} className="bg-muted text-muted-foreground">
        {text}
      </del>
    ) : mark === "new" ? (
      <ins key={i} className="bg-primary/25 underline-offset-2">
        {text}
      </ins>
    ) : (
      <span key={i}>{text}</span>
    )
  );
}

/** The lines of one text, or with `list` things of their own. */
export function Items({
  items,
  list = false,
}: {
  items: readonly Piece[][];
  list?: boolean;
}) {
  return (
    <ul
      className={cn(
        "m-0 max-w-prose min-w-0 space-y-0.5 break-words",
        list && items.length > 1 ? "list-disc pl-4" : "list-none p-0"
      )}
    >
      {items.map((item, i) => (
        <li key={i}>
          <Pieces pieces={item} />
        </li>
      ))}
    </ul>
  );
}

/** Labels with what belongs to them, one below the other. */
export function Labelled({ children }: { children: ReactNode }) {
  return (
    <div className="@container/parts">
      <dl className="m-0 grid gap-x-4 text-sm @[36rem]/parts:grid-cols-[6.5rem_minmax(0,1fr)] @[36rem]/parts:gap-y-1.5">
        {children}
      </dl>
    </div>
  );
}

export function LabelledPart({
  label,
  children,
}: {
  label: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="contents">
      <dt className="mt-1.5 text-xs text-muted-foreground @[36rem]/parts:mt-0.5">
        {label}
      </dt>
      <dd className="m-0 min-w-0">{children}</dd>
    </div>
  );
}

/** Labelled texts, one below the other. */
export function Parts({ parts }: { parts: readonly Part[] }) {
  return (
    <Labelled>
      {parts.map(({ label, list, items }) => (
        <LabelledPart key={label} label={label}>
          <Items items={items} list={list} />
        </LabelledPart>
      ))}
    </Labelled>
  );
}
