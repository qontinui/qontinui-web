import { entryParts } from "../_lib/entryParts";
import type { Entry, OverlordDocument } from "../_lib/ruleModel";
import { Parts } from "./Parts";

/** What an entry says below its title; the title is the caller's to show. */
export function EntryText({
  document,
  entry,
}: {
  document: OverlordDocument;
  entry: Entry;
}) {
  const parts = entryParts(document, entry, new Date());
  return parts.length === 0 ? null : <Parts parts={parts} />;
}
