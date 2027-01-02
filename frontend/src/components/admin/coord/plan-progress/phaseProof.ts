/**
 * Which phases a plan names, and which of them are confirmed.
 *
 * "Confirmed" means a landed pull request names the phase, somebody recorded
 * proof for it, or one landed pull request covers the whole plan. A phase
 * that is not confirmed may still be done.
 */

import type { DeliveryView } from "@/lib/api/operations/coordPlans";
import { numberInName, phaseName } from "./phaseLabels";

export interface PhaseRef {
  /** "10", "4b" or "B"; empty when the plan gives it none. */
  number: string;
  name: string;
}

export interface DeclaredPhase extends PhaseRef {
  /** Coord's index; null for a phase that coord knows by its letter or not
   *  at all. */
  index: number | null;
}

/** What coord keeps about a plan; null when that was not read. */
type Metadata = Record<string, unknown> | null;

/** The entries of a list. Some plans hold names alone. */
function entriesOf(metadata: Metadata, key: string) {
  const list = metadata?.[key];
  return (Array.isArray(list) ? (list as unknown[]) : []).map((entry) => {
    const { index, label, name } = (
      typeof entry === "string" ? { name: entry } : (entry ?? {})
    ) as Record<string, unknown>;
    return {
      index: typeof index === "number" ? index : null,
      label: typeof label === "string" ? label : null,
      name: typeof name === "string" ? name : "",
    };
  });
}

/** The phases a plan names: those with an index in order, then the others. */
function declaredPhases(
  metadata: Metadata,
  proof: DeliveryView | null
): DeclaredPhase[] {
  const entries = entriesOf(metadata, "phases");
  // Coord counts them where none has an index.
  const counted = entries.every((e) => e.index === null);
  const declared = entries.map(({ index, name }, i): DeclaredPhase => {
    const at = counted ? i + 1 : index;
    return {
      index: at,
      number: numberInName(name) ?? String(at ?? ""),
      name: phaseName(name),
    };
  });
  for (const { label, name } of entriesOf(metadata, "phase_labels"))
    if (label !== null)
      declared.push({ index: null, number: label, name: phaseName(name) });
  // Coord may know a phase whose name it never got.
  for (const index of proof?.phases_declared_indices ?? [])
    if (!declared.some((p) => p.index === index))
      declared.push({ index, number: String(index), name: "" });
  for (const number of [
    ...(proof?.phases_declared_labels ?? []),
    ...(proof?.phases_undeclared ?? []),
    ...entriesOf(metadata, "phases_undeclared").map((e) => e.name),
  ])
    if (!declared.some((p) => p.number === number))
      declared.push({ index: null, number, name: "" });
  const at = (p: DeclaredPhase) => p.index ?? Number.MAX_SAFE_INTEGER;
  return declared.sort((a, b) => at(a) - at(b));
}

/** What confirms a phase. */
export type Proof = "pull_request" | "whole_plan" | "recorded";

export type Confirmation = Proof | "nothing" | "not_read";

export const CONFIRMED_BY: Record<Proof, string> = {
  pull_request: "a landed pull request names it",
  recorded: "proof was recorded for it",
  whole_plan: "one landed pull request covers the whole plan",
};

const hasGap = (proof: DeliveryView, gap: RegExp) =>
  proof.evidence_gaps?.some((text) => gap.test(text)) ?? false;

/** "… for phase 2 could not be resolved": this gap is about that one. */
const OF_ONE_PHASE =
  /UNESTABLISHED ATTESTATION: phase attestation for phase (\d+) could/;

const proofOfOneWasRead = (proof: DeliveryView, index: number | null) =>
  !proof.evidence_gaps?.some((text) => {
    if (!/UNESTABLISHED ATTESTATION/.test(text)) return false;
    const one = OF_ONE_PHASE.exec(text)?.[1];
    return one === undefined || Number(one) === index;
  });

/** Did coord read what was recorded as proof? */
export const recordedProofWasRead = (proof: DeliveryView | null): boolean =>
  proof !== null && !hasGap(proof, /UNESTABLISHED ATTESTATION/);

function confirmationOf(
  { index, number }: DeclaredPhase,
  proof: DeliveryView | null
): Confirmation {
  if (proof === null) return "not_read";
  const delivered =
    index === null
      ? proof.phases_delivered_labels?.includes(number)
      : proof.phases_delivered?.includes(index);
  if (delivered) return "pull_request";
  if (index !== null && proof.phases_attested?.includes(index))
    return "recorded";
  if (proof.phases_complete_scope === true) return "whole_plan";
  const coordKnowsIt =
    index !== null || proof.phases_declared_labels?.includes(number);
  return coordKnowsIt && proofOfOneWasRead(proof, index)
    ? "nothing"
    : "not_read";
}

export interface ReadPhase extends DeclaredPhase {
  by: Confirmation;
}

export interface ConfirmedPhases {
  /** How many phases the plan names. */
  declared: number;
  confirmed: number;
  /** The phases nothing confirms, in the order of the plan. A list of plans
   *  names only the first three. */
  left: PhaseRef[];
  /** One landed pull request covers the whole plan. */
  wholePlan: boolean;
}

/** False when the plan may name more phases than coord could read. */
export function allAreKnown(
  metadata: Metadata,
  proof: DeliveryView | null
): boolean {
  if (proof === null) return false;
  if (proof.phases_complete_scope === true) return true;
  if (hasGap(proof, /UNREADABLE PHASE DECLARATION|MALFORMED PHASE KEY/))
    return false;
  const isEmpty = (key: string) => {
    const value = metadata?.[key];
    return value == null || (Array.isArray(value) && value.length === 0);
  };
  return (
    proof.phases_declared_indices != null ||
    (metadata !== null && isEmpty("phases") && isEmpty("phase_labels"))
  );
}

/** The phases of a plan with what confirms each, and the count; that is null
 *  when it is not known for every phase. */
export function readProof(
  metadata: Metadata,
  proof: DeliveryView | null
): { phases: ReadPhase[]; confirmed: ConfirmedPhases | null } {
  const phases = declaredPhases(metadata, proof).map((p) => ({
    ...p,
    by: confirmationOf(p, proof),
  }));
  if (
    proof === null ||
    !allAreKnown(metadata, proof) ||
    phases.some((p) => p.by === "not_read")
  )
    return { phases, confirmed: null };
  const left = phases.filter((p) => p.by === "nothing");
  return {
    phases,
    confirmed: {
      declared: phases.length,
      confirmed: phases.length - left.length,
      left: left.map(({ number, name }) => ({ number, name })),
      wholePlan: proof.phases_complete_scope === true,
    },
  };
}

export interface PhaseProof extends DeclaredPhase {
  /** Whether it is confirmed, and by what. */
  words: string;
}

/** What confirms each phase, where nothing but the proof is shown. */
export function phaseProofs(
  metadata: Metadata,
  proof: DeliveryView | null
): PhaseProof[] {
  return readProof(metadata, proof).phases.map(({ by, ...p }) => ({
    ...p,
    words:
      by === "not_read"
        ? "Could not be read"
        : by === "nothing"
          ? "Not confirmed"
          : `Confirmed: ${CONFIRMED_BY[by]}`,
  }));
}
