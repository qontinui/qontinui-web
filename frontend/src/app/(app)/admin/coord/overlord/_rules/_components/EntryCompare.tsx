import type { Piece } from "../_lib/changedWords";
import { comparedParts } from "../_lib/entryParts";
import type { ComparedPart, Texts } from "../_lib/entryParts";
import type { OverlordDocument } from "../_lib/ruleModel";
import { Items, Labelled, LabelledPart } from "./Parts";

interface Headings {
  beforeHeading: string;
  nowHeading: string;
}

function Side({
  heading,
  items,
  list,
}: {
  heading: string;
  items: readonly Piece[][];
  list: boolean;
}) {
  return (
    <div className="min-w-0 border-l-2 border-border pl-3">
      <p className="m-0 text-xs text-muted-foreground">{heading}</p>
      {items.length > 0 ? (
        <Items items={items} list={list} />
      ) : (
        <p className="m-0 text-muted-foreground">Nothing</p>
      )}
    </div>
  );
}

/** Parts of two texts: one that differs in both, any other once. */
export function ComparedParts({
  parts,
  beforeHeading,
  nowHeading,
}: Headings & { parts: readonly ComparedPart[] }) {
  if (parts.length === 0) return null;
  return (
    <Labelled>
      {parts.map(({ field, label, list, changed, before, now }) => (
        <LabelledPart
          key={field}
          label={
            changed ? (
              <>
                {label} <strong className="text-foreground">changed</strong>
              </>
            ) : (
              label
            )
          }
        >
          {changed ? (
            <div className="grid gap-x-4 gap-y-1.5 @[45rem]/overlord:grid-cols-2">
              <Side heading={beforeHeading} items={before} list={list} />
              <Side heading={nowHeading} items={now} list={list} />
            </div>
          ) : (
            <Items items={now} list={list} />
          )}
        </LabelledPart>
      ))}
    </Labelled>
  );
}

/**
 * Two texts of one entry. What differs stands beside each other, in a narrow place
 * above each other, with the words marked; what is the same stands there once. A
 * text may be an entry or a half-written form.
 */
export function EntryCompare({
  document,
  before,
  now,
  names,
  ...headings
}: Headings & {
  document: OverlordDocument;
  before: Texts;
  now: Texts;
  /** What a heading or a rule is called, by its id. */
  names: (id: string) => string;
}) {
  return (
    <ComparedParts
      parts={comparedParts(document, before, now, names, new Date())}
      {...headings}
    />
  );
}
