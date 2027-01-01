/**
 * Turn a raw DriftVerdict envelope into a human-digestible summary — the prose
 * a person reads instead of the agent-facing JSON. Generic across instances
 * (works off the uniform envelope fields), with a couple of instance-specific
 * touches where the components shape is well-known.
 */

import { citationCounts } from "./delivery-citations";
import {
  ageDates,
  formatRatio,
  ratioOf,
  formatReadingAge,
  pastLimit,
  readingAge,
  upperFirst,
  type ReadingAge,
} from "./status-presentation";
import type { DeliveryComponents, DoorShape, DriftVerdict } from "./types";
import { operatorWords } from "./words/operator";
import type { TwinWords } from "./words/types";

/** How a summary words what coord holds. */
export interface SummaryOptions {
  /**
   * The word a work unit's status is shown as. By default coord's own text,
   * verbatim — the operator must see what coord holds. Presentation mode
   * passes a fixed vocabulary (`presentedPlanStatus`): coord's status is
   * opaque text a tenant can write anything into (`waiting-on-<client>`), so
   * an evaluator is never shown it (plan
   * `2026-10-23-console-presentation-spaces` D3.3).
   */
  readonly statusWord?: (status: string) => string;
  /**
   * The shape of the door the verdict was read from; by default coord's twin
   * door, whose answer is a DriftVerdict. An `envelope` door's answer is not
   * one: its age, when one is served, is its worst bucket's — the bucket its
   * drift class comes from — and is named so; with none served its freshness
   * is UNKNOWN, never "live" (`status-presentation.ts` `readingAge`).
   */
  readonly doorShape?: DoorShape | null;
  /**
   * The first sentence, where the instance's own meaning of its drift class
   * is not the general one (a delivery verdict, `delivery-badge.ts`).
   */
  readonly opening?: string | null;
  /** The age past which the reading is marked as old (`ageLimitOf`). */
  readonly ageLimit?: number | null;
}

/**
 * Whether a target runs what was declared, or `null` where nobody could read
 * it. coord sends such a target as `in_sync: false`, either with the class
 * `unknown` or, for a website, with another class and no `deployed_sha`.
 */
export function syncRead(
  inSync: boolean | null,
  driftClass: string | null | undefined,
  deployedSha?: unknown
): boolean | null {
  const unread = inSync === false && deployedSha === null;
  return unread || driftClass === "unknown" ? null : inSync;
}

/** One short instance-specific clause when the components shape is known. */
function instanceClause(
  verdict: DriftVerdict,
  { statusWord = (status) => status }: SummaryOptions,
  words: TwinWords
): string | null {
  const c = verdict.components;
  if (!c || typeof c !== "object") return null;
  const comp = c as Record<string, unknown>;

  switch (verdict.instance) {
    case "schema": {
      const head = comp.applied_head;
      return typeof head === "string" ? words.verdict.schemaHead(head) : null;
    }
    case "dependency": {
      // A block for every root coord looks at, so an ecosystem can have several;
      // coverage 0 is a root it could not read.
      type Block = { ecosystem?: unknown; coverage?: unknown } | null;
      const blocks: Block[] = Array.isArray(comp.ecosystems)
        ? comp.ecosystems
        : [];
      const names = new Set<string>();
      for (const block of blocks) {
        const { ecosystem, coverage } = block ?? {};
        if (typeof ecosystem !== "string") continue;
        if (typeof coverage === "number" && coverage > 0) names.add(ecosystem);
      }
      return names.size > 0
        ? words.verdict.ecosystems([...names].join(", "))
        : null;
    }
    case "delivery": {
      // The anchor noun is generic over plan vs work-unit (coord generalized
      // delivery off the plan vocabulary). `anchor_kind` drives the wording; we
      // never decide rendering on an opaque status value.
      const anchorKind =
        comp.anchor_kind === "work_unit" ? "work_unit" : "plan";
      const statusLabel = words.delivery.statusLabel(anchorKind);
      const status =
        comp.status === undefined || comp.status === null
          ? null
          : statusWord(String(comp.status));
      // Every citation bucket is resolved by ONE reader shared with the card
      // (`delivery-citations.ts`) — count first, list second — so the prose and
      // the per-PR badges can never disagree about which citations blocked.
      const counts = citationCounts(c as DeliveryComponents);
      // `all_merged` is coord's DELIVERY PREDICATE, not the literal "every
      // citation merged" its name suggests — a closed-never-merged citation is
      // retired rather than counted (coord plan
      // `2026-08-18-closed-unmerged-citation-pins-shipped-forever`). Rendering
      // it as the words "all merged" would state something false about a unit
      // that delivered with a dead duplicate still cited, so the retired count
      // is named separately and only the BLOCKING citations feed the "still
      // unmerged" clause.
      const delivered = comp.all_merged;
      if (counts.total === 0) {
        // An empty list beside an error was not read: that is not "none".
        const unread = comp.error
          ? words.delivery.citationsUnread(String(comp.error))
          : null;
        if (unread !== null) return unread;
        return status !== null
          ? `${statusLabel} “${status}”; ${words.delivery.noneCitedClause}.`
          : words.delivery.noneCited(anchorKind);
      }
      const retiredClause =
        counts.retired > 0 ? `, ${words.delivery.retired(counts.retired)}` : "";
      // Below the predicate, the clause states the LITERAL breakdown. "none
      // landed" is a claim about `landed_count`, so it is only made when that
      // count says so — the predicate being absent or false is not evidence
      // that nothing landed, and asserting it there is the same class of
      // falsehood as saying "all merged" over a retired citation.
      const mergeClause =
        delivered === true
          ? counts.retired > 0
            ? `delivered${retiredClause}`
            : "all merged"
          : counts.blocking > 0
            ? `${words.delivery.unmerged(counts.blocking)}${retiredClause}`
            : counts.landed > 0
              ? `${counts.landed} landed${retiredClause}`
              : counts.retired > 0
                ? `none landed${retiredClause}`
                : words.delivery.mixed;
      const statusPart = status !== null ? `${statusLabel} “${status}”; ` : "";
      return `${statusPart}${words.delivery.cited(counts.total)}, ${mergeClause}.`;
    }
    default:
      return null;
  }
}

/** One key fact of a verdict, for a definition list. */
export interface VerdictFact {
  readonly label: string;
  /** The value in words ("UNKNOWN" for one with an `unknownReason`). */
  readonly value: string;
  /**
   * Why the value is UNKNOWN, when it is: a renderer puts it on the
   * ignorance floor, never as a plain value.
   */
  readonly unknownReason?: string;
}

export interface VerdictSummary {
  /** A one/two-sentence plain-language reading. */
  prose: string;
  /** Compact key facts for a definition list. */
  facts: VerdictFact[];
}

/**
 * The sentence on the verdict's trust, freshness and source. The staleness is
 * the verdict's age when it was read, never its age now: every summary is
 * shown beside, or after, the time it was read — a cached answer, one kept
 * after a failed read, or a lookup left on screen (`formatAgeWhenRead`).
 */
function trustSentence(
  verdict: DriftVerdict,
  age: ReadingAge,
  doorShape: DoorShape | null | undefined,
  words: TwinWords
): string {
  return words.verdict.trust({
    coverage: ratioOrNull(verdict.coverage),
    nothingRead: verdict.coverage === 0,
    credibility: ratioOrNull(verdict.credibility),
    age: age === null ? null : formatReadingAge(age, words),
    dates: ageDates(age, doorShape, verdict.age_basis),
    provenance: verdict.provenance ?? UNKNOWN_SOURCE,
  });
}

const UNKNOWN_SOURCE = "unknown source";

/** A ratio in words, or `null` for one the verdict did not carry. */
function ratioOrNull(value: Parameters<typeof ratioOf>[0]): string | null {
  return ratioOf(value) === null ? null : formatRatio(value);
}

/** A fact the reader is shown, or none where its label is withheld. */
function fact(
  label: string | null,
  value: string,
  unknownReason?: string
): VerdictFact[] {
  if (label === null) return [];
  return [{ label, value, ...(unknownReason ? { unknownReason } : {}) }];
}

/** The classes that claim nothing is wrong. */
const CLEAN_CLASSES = new Set(["none", "ok", "in_sync"]);

/**
 * What a verdict says of its part. A clean class over a coverage of 0, or
 * beside a place that did not settle its state (`surfaces_unread`), is
 * unknown, and the page calls the part blind. An observer of several parts
 * reports the lowest coverage among them, so at least one was not read, and
 * coord's config answer starts from empty lists, so it finds nothing wrong
 * where it read nothing. An unhappy class stands at any coverage: it was found.
 */
function verdictState(verdict: DriftVerdict, words: TwinWords): string {
  const unsettled =
    ratioOf(verdict.coverage) === 0 || (verdict.surfaces_unread ?? 0) > 0;
  return unsettled && CLEAN_CLASSES.has(verdict.drift_class ?? "")
    ? words.verdict.nothingRead
    : words.verdict.drift(verdict.drift_class, verdict.drift_subclass);
}

export function summarizeVerdict(
  subspaceId: string,
  verdict: DriftVerdict,
  options: SummaryOptions = {},
  words: TwinWords = operatorWords
): VerdictSummary {
  const name = upperFirst(words.parts.name(subspaceId));
  const age = readingAge(
    verdict.staleness_seconds,
    options.doorShape,
    verdict.age_basis
  );
  const ageText = formatReadingAge(age, words);
  const dates = ageDates(age, options.doorShape, verdict.age_basis);
  const limit = pastLimit(age, options.ageLimit ?? null, words);
  const total = verdict.surfaces_total;

  const sentences = [
    options.opening ??
      words.verdict.headline(name, verdictState(verdict, words)),
    // An answer that lists no place has nothing to trust or to date.
    ...(total === 0
      ? []
      : [trustSentence(verdict, age, options.doorShape, words)]),
  ];
  if (total !== undefined) {
    sentences.push(
      ...words.verdict.surfaces({
        total,
        unread: verdict.surfaces_unread ?? 0,
        worst: verdict.worst_surface ?? null,
        oldest: verdict.oldest_surface ?? null,
        reason: verdict.unknown_reason ?? null,
      })
    );
  }
  const extra = instanceClause(verdict, options, words);
  if (extra) sentences.push(extra);

  const labels = words.verdict.facts;
  const facts = [
    ...fact(
      labels.drift,
      // The class of one place of several says little without its cause.
      total !== undefined && verdict.drift_subclass
        ? `${verdict.drift_class} (${verdict.drift_subclass})`
        : (verdict.drift_class ?? "—")
    ),
    ...fact("Coverage", formatRatio(verdict.coverage)),
    ...fact(
      labels.credibility,
      words.reading.trustFact(
        formatRatio(verdict.credibility),
        verdict.coverage
      )
    ),
    ...fact(
      labels.age,
      age === null
        ? ageText
        : words.reading.ageFact(
            (dates === "reading"
              ? ageText
              : words.reading.partAge[dates].fact(ageText)) +
              (limit === null ? "" : `, ${limit}`),
            verdict.coverage
          ),
      age === null ? words.reading.ageUnserved : undefined
    ),
    ...fact(labels.source, verdict.provenance ?? UNKNOWN_SOURCE),
    ...(verdict.d3_outcome ? fact(labels.effect, verdict.d3_outcome) : []),
  ];

  return { prose: sentences.join(" "), facts };
}
