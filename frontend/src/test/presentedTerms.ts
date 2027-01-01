/**
 * The words `/digital-twin` never shows a viewer who is not an operator, with
 * the endings each takes (plan
 * `2026-12-24-digital-twin-presented-wording-and-catalogue-names` D8). One list
 * for the page (`page.presented-words.test.tsx`) and for the captions and
 * notices beside it (`twinCaptions.test.tsx`).
 */

const PRESENTED_TERMS: readonly { term: string; pattern: RegExp }[] = [
  { term: "Ξ, λ, τ, ⋈", pattern: /[Ξλτ⋈]/ },
  { term: "sub-space", pattern: /\bsub-?spaces?\b/i },
  { term: "manifest", pattern: /\bmanifests?\b/i },
  { term: "taxonomy", pattern: /\btaxonom(?:y|ies)\b/i },
  { term: "coord", pattern: /\bcoord\b/i },
  { term: "observer", pattern: /\bobservers?\b/i },
  { term: "probe", pattern: /\b(?:un)?prob(?:e|es|ed|ing)\b/i },
  { term: "verdict", pattern: /\bverdicts?\b/i },
  { term: "envelope", pattern: /\benvelopes?\b/i },
  { term: "drift", pattern: /\bdrift(?:s|ed|ing)?\b/i },
  { term: "credibility", pattern: /\bcredibility\b/i },
  { term: "honesty", pattern: /\bhonesty\b/i },
  { term: "blind", pattern: /\bblind\b/i },
  { term: "cov", pattern: /\bcov\b/i },
  { term: "cred", pattern: /\bcred\b/i },
  { term: "work-unit", pattern: /\bwork-units?\b/i },
  { term: "work unit", pattern: /\bwork units?\b/i },
  { term: "tenant", pattern: /\btenants?\b/i },
  { term: "not askable", pattern: /\bnot askable\b/i },
  { term: "observe", pattern: /\bobserv(?:e|es|ed|ing|ation|ations)\b/i },
  { term: "credibly", pattern: /\bcredibly\b/i },
  { term: "gate", pattern: /\bgates?\b/i },
  { term: "intent document", pattern: /\bintent documents?\b/i },
  { term: "ask it", pattern: /\bask it\b/i },
  { term: "runner", pattern: /\brunners?\b/i },
  { term: "slug", pattern: /\bslugs?\b/i },
  { term: "PR", pattern: /\bprs?\b/i },
  { term: "a snake_case word", pattern: /\b[a-z0-9]+(?:_[a-z0-9]+)+\b/i },
  { term: "a word ending in .rs", pattern: /[\w-]+\.rs\b/i },
];

/** The internal terms in `text`, by the name the list gives each. */
export function internalTermsIn(text: string): string[] {
  return PRESENTED_TERMS.filter(({ pattern }) => pattern.test(text)).map(
    ({ term }) => term
  );
}
