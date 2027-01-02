/** Where the things that a plan's page names are opened. */
import type { Ask } from "./types";

const at = (base: string) => (key: string) =>
  `${base}${encodeURIComponent(key)}`;

/** How far a plan got. */
export const planHref = at("/admin/coord/subprojects/");
/** Where its status is changed and proof is added. */
export const unitHref = at("/admin/coord/work-units/");
/** The plan among all plans. */
export const planSearchHref = at("/admin/coord/plans?q=");
export const gateHref = at("/admin/coord/gates?gate=");
const questionHref = at("/admin/coord/questions/");

/** Where the operator ends a wait that only they can end. */
export const askHref = (ask: Pick<Ask, "question_id" | "gate_id">): string =>
  ask.question_id === null
    ? gateHref(ask.gate_id ?? "")
    : questionHref(ask.question_id);
