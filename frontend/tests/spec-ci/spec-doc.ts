/**
 * What run-spec-ci.ts accepts as a spec. discoverSpecs skips every other
 * `state-machine.derived.json` without a word, so a spec that fails this is
 * one Spec CI never runs. settle-anchors.test.ts calls the same predicate over
 * the committed specs, so the two cannot drift apart.
 */
export function isRunnableSpecDoc(
  doc: unknown
): doc is Record<string, unknown> & { id: string; states: unknown[] } {
  if (typeof doc !== "object" || doc === null || Array.isArray(doc)) {
    return false;
  }
  const { id, states } = doc as { id?: unknown; states?: unknown };
  return typeof id === "string" && Array.isArray(states);
}
