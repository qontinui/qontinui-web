/**
 * Captions for the coordination overview lens surface (`/admin/coord/home`).
 *
 * One file per lens surface (plan `2026-10-23-console-presentation-spaces`
 * D5): a phase captioning a tile of THIS page adds its entry here, keyed
 * `coordination-overview.<tile>`, and never touches another surface's file.
 *
 * Phase 2 captions every region the page renders, in the order it shows
 * them (`RegionCaption` mounts each, presentation mode only). A region shows
 * its title and its ONE-sentence `oneLiner` only (`Caption` `brief`); the
 * page caption alone renders `whyItMatters`, which each region keeps as the
 * record of why the sentence is true. Every sentence
 * is a claim about the page, checked against it: what each region derives is
 * in `components/admin/coord/coordHomeStatus.ts`, what it renders in
 * `app/(app)/admin/coord/home/_components/HomeSections.tsx`.
 */

import { copy, term, type SurfaceCaptions } from "./captionTypes";

export const COORDINATION_OVERVIEW_CAPTIONS = {
  "coordination-overview.page": {
    title: "Coordination overview",
    oneLiner: copy`The state of every project on one screen: what is moving, what is waiting, and what needs the ${term("operator", "operator")}.`,
    whyItMatters: copy`Many agents work at once, and the ${term("coord", "coordination service")} keeps their ${term("claim", "claims")}, ${term("work_unit", "work units")} and ${term("gate", "gates")} consistent, so a whole fleet's work reads as one story instead of hundreds of separate events.`,
  },
  "coordination-overview.strip": {
    title: "At a glance",
    oneLiner: copy`One headline for the whole view: whether anything needs the ${term("operator")}, whether anything is degrading, and which parts of the view could not be read.`,
    // `deriveHomeStrip`: green only when every block was read, the sources
    // list was served with nothing unread, nothing needs the operator,
    // nothing is degrading and the latest read did not fail. Anything else
    // floors it at amber, and its detail line says what was not read.
    whyItMatters: copy`The headline turns green only when every part of the view was read and nothing needs attention, so a calm headline is a reading, never a default; anything the ${term("coord", "coordination service")} could not read keeps it amber, and the line under it says what.`,
  },
  "coordination-overview.needs-you": {
    title: "Waiting on the operator",
    // Questions and operator approval gates, in coord's order (oldest
    // first). While presenting a recommendation is its descriptor: every one
    // is `repo: null`, so `redactionVerdict` withholds its words, and the row
    // shows only that one was given. An approval carries none, and says so.
    // While coord serves no `needs_me` block, the region is the two counts
    // read from the Gates and Questions lists (`QueueCounts`); once it does,
    // the decisions themselves. The sentence is true of both.
    oneLiner: copy`The questions and approvals waiting on the ${term("operator")}, and how many there are; what they say stays with the ${term("operator")}.`,
    // The detail lines "Recommended" and "If you overturn it" read as their
    // descriptors, each "none given" / "not stated" when absent: coord serves
    // both as null for every operator gate, and an agent may give either
    // without the other. The count is coord's own total (`needsDisplayCount`), and "Nothing needs
    // you" is said only over a read block with a zero (`nothingNeedsYou`).
    whyItMatters: copy`Each decision shows whether the agents recommended an answer and whether they said what changes if it is overturned; an approval carries neither. The ${term("coord", "coordination service")} counts them itself, so a list it could not read is shown as ${term("unknown")} rather than as empty.`,
  },
  "coordination-overview.degrading": {
    title: "What is degrading",
    // Each row's time is the onset coord OBSERVED; its collapsed line and the
    // tally under the list say whether an agent response is bound
    // (`remediationShort`, `remediationTallySentence`).
    // The machine line counts the roster the Dev Ops badge counts
    // (`MachineHealthLine`, `homeSupplements.ts`).
    oneLiner: copy`Infrastructure problems open now, each dated by when the ${term("coord", "coordination service")} first observed it and whether an agent response is bound to it or it waits on someone, and how many machines are not healthy.`,
    // The per-area freshness lines under the list (`planeFreshnessPhrase`).
    whyItMatters:
      "Under the list, each area shows whether its watchers are running on time, so a quiet list can be told apart from a blind one.",
  },
  "coordination-overview.on-track": {
    title: "Work by state",
    // One row per repository coord groups the units under (plus the units
    // that name none), its summary the four classes `groupSummary` prints.
    oneLiner: copy`Every repository's ${term("work_unit", "work units")} counted by state (shipped, in flight, waiting, or without a recorded change), with the current initiative below.`,
    // The no-recorded-change units are listed, per repository, under the
    // list and visible without a click (`NamedNoChangeBlock`); a repo row's
    // detail lists its waiting units (`NamedUnits`), each with its age
    // (`namedUnitAgePhrase`). While
    // presenting a unit's title shows only when every repository it may
    // belong to is first-party (`namedUnitRepos`); coord groups units under
    // bare repository names today, so most read as their descriptor. A count
    // coord did not serve is a dash.
    whyItMatters: copy`The units with no recorded change are listed under the repository list, each with how long it has gone without one, so slow work is visible rather than lost in a total; a unit is named only where it can be attributed to the ${term("tenant", "tenant")}'s own repositories, and a count that was not read shows as ${term("unknown")}, never as zero.`,
  },
  "coordination-overview.correct": {
    title: "Is the verified work correct?",
    oneLiner:
      "How much of the work the fleet reports as verified survives an independent check.",
    // `CorrectSection`: what was never independently checked, then coverage
    // and calibration over 84 and 28 days (`CorrectnessReading`); plain words
    // and no number when coord gave no reading.
    whyItMatters:
      "It leads with the share nobody independent has checked, so a good result over a few checks cannot pass for all of the work, and it says plainly when there is no reading instead of showing a score.",
  },
  "coordination-overview.does-not-know": {
    title: "What this view does not know",
    // Coord's `does_not_know` list: each source, its state, its read time
    // (a watcher's last successful run) and its freshness bound.
    // `DoesNotKnowSection`: the unread sources listed, then the areas it read
    // whose faults reach this view slower than the fault-to-visibility
    // target (`detection_bound:<plane>` rows, listed in the open), the other
    // read ones behind one disclosure; while presenting, sources not built
    // yet are counted on one line rather than listed.
    oneLiner: copy`The sources the ${term("coord", "coordination service")} could not fully read for this view and the areas whose faults reach this view slower than the fault-to-visibility target, with the other sources it read one click down.`,
    whyItMatters:
      "A view that names what it could not read is one whose calm parts can be trusted: a source that was not read stays on this list, marked as not read, instead of being dropped.",
  },
} as const satisfies SurfaceCaptions<"coordination-overview">;
