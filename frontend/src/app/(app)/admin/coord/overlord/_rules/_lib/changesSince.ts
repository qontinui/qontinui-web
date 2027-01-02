/** What changed in a document since somebody last looked, and who did it. */

import type { ProjectPin } from "@/services/http-client";
import type { PromptDocumentVersionMeta } from "../../../prompt-documents/types";
import { listVersions, readVersion } from "./documentRead";
import { creditOf, textKey, writtenOnPage } from "./entryHistory";
import type { Credit } from "./entryHistory";
import { changesBetween } from "./ruleCompare";
import type { EntryChange } from "./ruleCompare";
import { BY_AGENT } from "./ruleModel";
import type { Entry, OverlordDocument } from "./ruleModel";

/** One entry that reads differently. `on`, `by` and `note` are those of its last change. */
export interface CreditedChange extends EntryChange, Credit {
  /** It was changed more than once. */
  several: boolean;
  /** An agent made one of the changes. */
  byAgent: boolean;
  /** You made all of them on a page: no program was changed together with the text. */
  onlyOnPage: boolean;
  /** Until when `before` stood; null when that is not known. */
  until: string | null;
}

export interface Changes {
  changes: CreditedChange[];
  /**
   * When the document was first written, if that was after the time asked for: the
   * changes are then those since its first version. Null otherwise.
   */
  writtenDown: string | null;
}

/** Each version is a large text. What is older than these counts as one change. */
const MOST_READ = 20;

/** One version, and what the document held from then on. */
interface Step {
  /** Null: several versions in one step, so none of them can be credited. */
  version: PromptDocumentVersionMeta | null;
  entries: readonly Entry[];
}

/** The steps that changed entry `id`, each with its credit, the oldest first. */
function touches(
  id: string,
  before: readonly Entry[],
  steps: readonly Step[]
): { version: Step["version"]; credit: Credit }[] {
  const find = (entries: readonly Entry[]) =>
    entries.find((e) => e.id === id) ?? null;
  let was = find(before);
  return steps.flatMap(({ version, entries }) => {
    const earlier = was;
    was = find(entries);
    return textKey(was) === textKey(earlier)
      ? []
      : [{ version, credit: creditOf(earlier, was, version) }];
  });
}

/** The entries of `now` that read differently than at `since` (ISO 8601). */
export async function changesSince(
  name: OverlordDocument,
  since: string,
  now: { entries: readonly Entry[]; version: number },
  pin: ProjectPin
): Promise<Changes> {
  const versions = (await listVersions(name, pin)).filter(
    (v) => v.version_number <= now.version
  );
  const first = versions[versions.length - 1];
  if (first === undefined) return { changes: [], writtenDown: null };
  const seen = versions.find(
    (v) => Date.parse(v.created_at) <= Date.parse(since)
  );
  const writtenDown = seen ? null : first.created_at;
  const then = seen ?? first;
  const later = versions.slice(0, versions.indexOf(then));
  if (later.length === 0) return { changes: [], writtenDown };

  const read = async ({ version_number }: PromptDocumentVersionMeta) =>
    (await readVersion(name, version_number, pin)).entries;
  const before = await read(then);
  const steps = await Promise.all(
    later
      .slice(0, MOST_READ)
      .reverse()
      .map(async (version, i) => ({
        version: i === 0 && later.length > MOST_READ ? null : version,
        entries: await read(version),
      }))
  );
  const changes = changesBetween(before, now.entries).map((change) => {
    const touched = touches(change.id, before, steps);
    const [first] = touched;
    const last = touched[touched.length - 1];
    return {
      ...change,
      ...(last?.credit ?? { on: null, by: null, note: null }),
      several: touched.length > 1 || first?.version === null,
      byAgent: touched.some(({ credit }) => credit.by === BY_AGENT),
      onlyOnPage:
        touched.length > 0 &&
        touched.every(({ version }) => version && writtenOnPage(version)),
      until: first?.version?.created_at ?? null,
    };
  });
  return { changes, writtenDown };
}
