/**
 * Test support, imported by tests only. Names the landing page must not show (plan
 * 2026-12-08-qontinui-io-landing-page-shows-the-factorys-built-products, D2): the retailer the B2B
 * portal was built for and the sales channel. Both names already appear elsewhere in this repository,
 * so this list hides nothing; it exists so the page and its data cannot show them. Matching is by
 * substring, case-insensitive, so compounds such as a host or package name are caught too.
 */
const WITHHELD = /bauhaus|meryts/gi;

/** Every occurrence in `text` of a name the page must not show. */
export function withheldWordsIn(text: string): string[] {
  return text.match(WITHHELD) ?? [];
}

/** A compound containing a withheld name, for the check's own negative control. */
export const PLANTED_WITHHELD_WORD = "BauhausB2B";
