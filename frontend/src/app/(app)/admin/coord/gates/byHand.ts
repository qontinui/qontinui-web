/**
 * Which approvals are really jobs: something a person has to do by hand (a
 * GitHub setting, a sign-in, a command as root) and then report as done.
 *
 * Coord stores nothing that says so. Read 2027-01-01 on the 67 approvals that
 * are not branch clean-up: predicate kind, audience, gate class and follow-up
 * are the same on jobs and on yes/no decisions, so only the wording can tell.
 *
 * The rule is narrow on purpose. It asks for one of a few fixed ways of
 * handing over a job, and a question is never one. A job it misses stays
 * under Decisions, where it stood before, with the same buttons.
 */

/** The text says in so many words that a person has to do it. */
const NEEDS_A_PERSON =
  /\bonly the operator can\b(?! (?:approve|decide|authori[sz]e|clear))|\bblocked on (?:the )?operator\b(?! (?:approval|decision))|\bneeds the operator\b(?!'s| to (?:approve|decide|authori[sz]e)| (?:approval|decision))|\boperator action:|\boperator-held inputs\b|\bneeded from a human\b|\broot required\b|\bno agent can do this\b|\bagents must not\b/i;

/** The approval is the report of a finished job: "then approve", "approve
 *  once the key is revoked", "attest this gate with the result". A
 *  recommendation to approve later is advice on a decision, not that. */
const APPROVE_MEANS_DONE =
  /\bthen,? (?:approve|attest)\b|\(\d\) approve this gate\b|(?<!\brecommend(?:ed|ation)?\s?[:—–-]?\s?)\b(?:approve|attest) (?:this |it )?(?:when|once|after)\b|\battest this gate\b/i;

/** A way through settings screens: "Settings > Actions > General". */
const SETTINGS_PATH = /\bSettings (?:>|→|->) \w/;

/** It opens with the order to do something, in the words such jobs use.
 *  "Verify" and "Implement" are not here: agents do those. */
const OPENS_WITH_A_JOB =
  /^(?:add|configure|create|grant|move|provision|rotate|run|send|set|subscribe)\b/i;

/** With a plain recommendation to approve, such an order asks for permission.
 *  "Approve as specified" and "approve now" stand under jobs as well. */
const RECOMMENDS_APPROVAL =
  /\brecommend(?:ed|ation)?\s?[:—–-]?\s?approve\b(?! (?:as specified|now)\b)/i;

/** It asks for a yes or no, or says that an agent does it after a yes. */
const ASKS_FOR_A_DECISION =
  /^(?:approve|decision|may|should|shall|can|do|does|adopt|arm)\b|\bapprove an agent\b|(?<!then )\bapprove or reject\b/i;

/** The text up to the end of its first sentence. */
function firstSentence(text: string): string {
  return /^[\s\S]*?[.!?](?=\s|$)/.exec(text)?.[0] ?? text;
}

/** Whether an approval's question hands the operator a job to do by hand. */
export function isByHandJob(question: string): boolean {
  const text = question.trim();
  if (ASKS_FOR_A_DECISION.test(text)) return false;
  // "Has the key been reset? Approve once it is." asks whether a job is done.
  if (/\?(?:\s|$)/.test(text) && !/^(?:has|have)\b/i.test(text)) return false;
  return (
    NEEDS_A_PERSON.test(text) ||
    APPROVE_MEANS_DONE.test(text) ||
    SETTINGS_PATH.test(text) ||
    (OPENS_WITH_A_JOB.test(text) && !RECOMMENDS_APPROVAL.test(text))
  );
}

/** Hosts a job names as a setting's value or a check, not as a page to open. */
const NOT_A_PAGE = /^(?:localhost|127\.|\[::1\]|api\.)/;
const LINK =
  /https?:\/\/[^\s<>()"'`,;]+|(?<![\w./-])\/admin\/coord\/[\w/-]+(?:[?#][^\s<>()"'`;]+)?/g;

/** A page the job's text names: a path in this app, or a full address. */
export interface JobLink {
  href: string;
  /** In this app, so it opens here. */
  internal: boolean;
}

/** The pages a job's text names, once each, in the order of the text. */
export function jobLinks(text: string): JobLink[] {
  const found = new Map<string, JobLink>();
  for (const [raw] of text.matchAll(LINK)) {
    let end = raw.length;
    while (end > 0 && ".,:/]}*".includes(raw.charAt(end - 1))) end -= 1;
    const href = raw.slice(0, end);
    const internal = href.startsWith("/");
    if (!internal) {
      if (!URL.canParse(href)) continue;
      const url = new URL(href);
      // "https://github.com@elsewhere.example" does not open github.com.
      if (url.username || url.password) continue;
      if (NOT_A_PAGE.test(url.host)) continue;
    }
    found.set(href, { href, internal });
  }
  return [...found.values()];
}

/** About how far into the text the collapsed row's four lines reach. */
export const SHOWN_CHARS = { phone: 200, wide: 380 } as const;
const WHY =
  /(?:^|[.;)]\s|\n)[^\S\n]{0,8}(?:why:\s{0,8}(\S)|(unblocks|until (?:then|it|this|they|these|that)|without it)\b)/i;

/**
 * The sentence in which the text itself says why the job matters ("Why: …",
 * "Until then …"), when it stands past the first `shown` characters, so the
 * collapsed row may not show it; `null` when there is none. Never a guess: most jobs state no reason.
 */
export function jobReason(
  text: string,
  shown: number = SHOWN_CHARS.phone
): string | null {
  const match = WHY.exec(text);
  const lead = match?.[1] ?? match?.[2];
  if (!match || !lead) return null;
  const start = match.index + match[0].length - lead.length;
  if (start < shown) return null;
  return firstSentence(text.slice(start)).trim();
}
