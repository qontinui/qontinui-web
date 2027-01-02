/**
 * The Style page's words and order, apart from how they are drawn (plan
 * `2027-01-01-every-ui-project-keeps-style-and-media-in-one-layout-and-the-overview-shows-it`,
 * Phase 5). Each state has its own sentence: "nothing is recorded", "it could
 * not be read" and "it is still being collected" never look alike.
 */

import { format, parseISO } from "date-fns";
import {
  StyleRequestError,
  type StyleApp,
  type StyleExclusion,
  type StyleLeaf,
  type StyleLibrary,
  type StyleList,
  type StyleLook,
  type StyleLookPart,
  type StyleMedia,
  type StyleTypeface,
} from "./style-api";

const list = new Intl.ListFormat("en", { type: "conjunction" });
const byName = new Intl.Collator("en", { sensitivity: "base", numeric: true });

const count = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;

export function styleDate(date: Date): string {
  return format(date, "d MMM yyyy");
}

// ---------------------------------------------------------------------------
// The look and what is not decided about it
// ---------------------------------------------------------------------------

/** Nobody has decided it: there is no value, or one is in use all the same. */
export function isNotDecided(state: StyleLookPart["state"]): boolean {
  return state === "undecided" || state === "in_use";
}

export function undecidedParts(look: StyleLook): StyleLookPart[] {
  return look.parts.filter((part) => isNotDecided(part.state));
}

/** Names a stylesheet has for "whatever the device uses", not for a typeface. */
const DEVICE_TYPEFACES = new Set([
  "-apple-system",
  "blinkmacsystemfont",
  "system-ui",
  "ui-sans-serif",
  "ui-serif",
  "ui-monospace",
  "ui-rounded",
  "sans-serif",
  "serif",
  "monospace",
]);
export const DEVICE_TYPEFACE = "the device’s own typeface";

export function isDeviceTypeface(family: string): boolean {
  return DEVICE_TYPEFACES.has(family.trim().toLowerCase());
}

/** "Geist and Newsreader"; a stylesheet's word for the device's own typeface
 *  becomes those words. */
export function typefaceNames(families: readonly string[]): string {
  const names = families.map((f) =>
    isDeviceTypeface(f) ? DEVICE_TYPEFACE : f
  );
  return list.format([...new Set(names)]);
}

/** What a reader sees where a part is not decided: "the name is shown instead",
 *  "shown in Geist for now". */
export function shownInstead(part: StyleLookPart): string {
  const standsIn = part.stands_in?.trim().replace(/\.$/, "");
  switch (part.part) {
    case "logo":
      if (part.values.length > 0) return "one is in use for now";
      return !standsIn || /^the (name|words)\b/i.test(standsIn)
        ? "the name is shown instead"
        : `in its place: ${standsIn}`;
    case "typeface":
    case "code_typeface":
      return `shown in ${
        part.values.length > 0
          ? typefaceNames(part.values)
          : standsIn || DEVICE_TYPEFACE
      } for now`;
    default:
      return `shown in ${standsIn || "the colours in use today"}`;
  }
}

/** One undecided part as a whole sentence, for the product's page. */
export function undecidedSentence(part: StyleLookPart): string {
  if (part.part === "logo" && part.values.length === 0)
    return `No logo decided yet — ${shownInstead(part)}`;
  return `${part.name} — ${shownInstead(part)}`;
}

/** The undecided parts by name, for one row of the list. */
export function undecidedSummary(look: StyleLook): string {
  const names = undecidedParts(look).map((p) => p.name.toLowerCase());
  return names.length === 0
    ? "Every part of the look is decided"
    : `Not decided: ${names.join(", ")}`;
}

export function partNamed(
  look: StyleLook,
  part: StyleLookPart["part"]
): StyleLookPart | undefined {
  return look.parts.find((p) => p.part === part);
}

/** The product's typeface in a few words; null when it has none to name. */
export function typefaceSummary(look: StyleLook): string | null {
  const part = partNamed(look, "typeface");
  if (!part || part.state === "none") return null;
  const names =
    part.values.length > 0
      ? typefaceNames(part.values)
      : part.stands_in || DEVICE_TYPEFACE;
  return names.charAt(0).toUpperCase() + names.slice(1);
}

// ---------------------------------------------------------------------------
// The list
// ---------------------------------------------------------------------------

/** Products with something undecided first, then those with no readable style,
 *  then the rest; each group by name. */
export function inListOrder(apps: readonly StyleApp[]): StyleApp[] {
  const rank = (app: StyleApp) =>
    app.look ? (undecidedParts(app.look).length > 0 ? 0 : 2) : 1;
  return [...apps].sort(
    (a, b) => rank(a) - rank(b) || byName.compare(a.name, b.name)
  );
}

/** Beside a product whose own record gives it no name. */
export const NAMED_AFTER_REPOSITORY = "Named after its repository";

/** What a reader calls the product. Without a recorded name the team knows it
 *  by its repository; to a customer that word says nothing. */
export function productName(
  app: Pick<StyleApp, "name" | "name_source">,
  isTeam: boolean
): string {
  return app.name_source === "declared" || isTeam
    ? app.name
    : "A product without a name yet";
}

/** Names more than one product has, so a row can say which one it is. */
export function sharedNames(apps: readonly StyleApp[]): ReadonlySet<string> {
  const seen = new Set<string>();
  const shared = new Set<string>();
  for (const { name } of apps) (seen.has(name) ? shared : seen).add(name);
  return shared;
}

/** "2 of 10 products have undecided parts. 3 have no recorded style." */
export function listSummary(apps: readonly StyleApp[]): string {
  const recorded = apps.filter((a) => a.look);
  const undecided = recorded.filter(
    (a) => a.look && undecidedParts(a.look).length > 0
  ).length;
  const missing = apps.filter((a) => a.state === "not_recorded").length;
  const unread = apps.length - recorded.length - missing;
  const said: string[] = [];
  if (undecided > 0)
    said.push(
      `${undecided} of ${count(apps.length, "product", "products")} ${undecided === 1 ? "has" : "have"} undecided parts.`
    );
  else if (recorded.length > 0)
    said.push(
      recorded.length === apps.length
        ? "Every part of the look is decided in every product."
        : `Every part of the look is decided in ${recorded.length} of ${apps.length} products.`
    );
  if (missing > 0)
    said.push(
      `${missing} ${missing === 1 ? "has" : "have"} no recorded style.`
    );
  if (unread > 0) said.push(`${unread} could not be read.`);
  return said.join(" ");
}

/** What to say of the repositories that could not tell whether they hold a
 *  product. They are not products, so they get no row. */
export function unreadSentences(unread: StyleList["unread"]): string[] {
  const reading = unread.filter((r) => r.state === "reading").length;
  const failed = unread
    .filter((r) => r.state !== "reading")
    .map((r) => r.repo.split("/").pop() ?? r.repo)
    .sort(byName.compare);
  const said: string[] = [];
  if (reading > 0)
    said.push(
      `We are still collecting ${reading} more. Try again in a minute.`
    );
  if (failed.length > 0)
    said.push(
      `We could not read ${failed.length} more: ${list.format(failed)}. ${failed.length === 1 ? "It is" : "They are"} tried again by ${failed.length === 1 ? "itself" : "themselves"}.`
    );
  return said;
}

// ---------------------------------------------------------------------------
// A product's state and how new it is
// ---------------------------------------------------------------------------

export const NOT_RECORDED = "No style recorded yet. The team adds it.";
export const COULD_NOT_READ =
  "We could not read this one. It is tried again by itself.";
/** The same for the whole list. Also what a reader sees where the service that
 *  collects the styles does not know the question yet: never "not recorded". */
export const COULD_NOT_READ_ANY =
  "We could not read the styles. This is tried again by itself.";
export const STILL_COLLECTING =
  "We are still collecting this. Try again in a minute.";
export const NOT_SHARED = "The team has not shared this with you.";
export const SEEN_ONLINE = "What people see online can be older.";

/** The sentence for a product with no style to show. */
export function stateSentence(app: Pick<StyleApp, "state">): string {
  return app.state === "not_recorded" ? NOT_RECORDED : COULD_NOT_READ;
}

/** The sentence for a refused request, or null for a failure that is not the
 *  style's own (a lost connection, an expired session). */
export function refusalSentence(
  error: unknown,
  of: "list" | "product"
): string | null {
  if (!(error instanceof StyleRequestError)) return null;
  switch (error.code) {
    case "not_shared_with_you":
      return NOT_SHARED;
    case "style_still_reading":
      return STILL_COLLECTING;
    case "style_could_not_read":
      return of === "list" ? COULD_NOT_READ_ANY : COULD_NOT_READ;
    case "style_product_not_found":
      return "This project has no such product.";
    default:
      return null;
  }
}

/** Whether what is shown is known to be the newest version, and its date:
 *  the version's own, or for one that may have changed since, the last time it
 *  was read (as far as that is known). */
export function versionOf(
  app: Pick<StyleApp, "mirror" | "commit_time">,
  asOf: Date
): { newest: boolean; date: string | null } {
  const { state, fetched_seconds_ago: ago } = app.mirror;
  const newest = state === "current";
  const read =
    !newest && state !== "behind" && typeof ago === "number"
      ? new Date(asOf.getTime() - ago * 1000)
      : app.commit_time
        ? parseISO(app.commit_time)
        : null;
  return { newest, date: read && styleDate(read) };
}

export function maybeChanged(date: string | null): string {
  return date
    ? `Last read ${date}; it may have changed since.`
    : "It may have changed since it was last read.";
}

/** The product page's line under the name. */
export function versionSentence(
  app: Pick<StyleApp, "mirror" | "commit_time">,
  asOf: Date
): string {
  const { newest, date } = versionOf(app, asOf);
  const lead = newest
    ? `From the newest version${date ? `, ${date}` : ""}.`
    : maybeChanged(date);
  return `${lead} ${SEEN_ONLINE}`;
}

// ---------------------------------------------------------------------------
// Files: what they are for, the right to use them, and AI
// ---------------------------------------------------------------------------

const LICENCE_NAMES: Readonly<Record<string, string>> = {
  MIT: "the MIT License",
  ISC: "the ISC License",
  "OFL-1.1": "the SIL Open Font License",
  "Apache-2.0": "the Apache License 2.0",
  "CC0-1.0": "Creative Commons Zero",
  "CC-BY-4.0": "Creative Commons Attribution 4.0",
  "CC-BY-SA-4.0": "Creative Commons Attribution-ShareAlike 4.0",
};

type Rights = Pick<StyleMedia, "licence" | "licence_note">;

export const RIGHT_NOT_KNOWN = "Right of use not known";

export function rightOfUse({ licence, licence_note: note }: Rights): string {
  if (licence === "unknown") return RIGHT_NOT_KNOWN;
  if (licence === "own") return "Made by us";
  if (licence === "commercial")
    return `Licensed: ${note ?? "the terms are not recorded"}`;
  // A licence that forbids business use is not "free to use" for a business.
  if (/-NC\b|^LicenseRef-/i.test(licence))
    return `Licensed: ${note ?? licence}`;
  return `Free to use under ${LICENCE_NAMES[licence] ?? licence}`;
}

export const AI_NOT_KNOWN = "Not known whether AI was used";

/** Null where AI is known not to have been used: there is nothing to tell. */
export function useOfAi(made: boolean | null | undefined): string | null {
  return made === true ? "Made with AI" : made === false ? null : AI_NOT_KNOWN;
}

type Judged = Rights & Pick<StyleMedia, "ai_generated">;

/** Only when something is not known. */
export function rightsNotices(items: readonly Judged[]): string[] {
  const noRight = items.filter((i) => i.licence === "unknown").length;
  const noAi = items.filter((i) => i.ai_generated == null).length;
  const of = `of ${count(items.length, "item", "items")}`;
  return [
    ...(noRight > 0 ? [`${RIGHT_NOT_KNOWN} for ${noRight} ${of}.`] : []),
    ...(noAi > 0 ? [`${AI_NOT_KNOWN} for ${noAi} ${of}.`] : []),
  ];
}

export interface FileGroups {
  pictures: StyleMedia[];
  icons: StyleMedia[];
  videos: StyleMedia[];
  fonts: StyleMedia[];
  /** The team's own working files: in the repository, never in the product. */
  sources: StyleMedia[];
}

export function groupFiles(media: readonly StyleMedia[]): FileGroups {
  const shipped = media.filter((m) => m.placement !== "sources");
  const of = (...categories: StyleMedia["category"][]) =>
    shipped
      .filter((m) => categories.includes(m.category))
      // The brand's own before the rest, then by what a reader calls it.
      .sort(
        (a, b) =>
          Number(b.category === "brand") - Number(a.category === "brand") ||
          byName.compare(fileTitle(a), fileTitle(b))
      );
  return {
    pictures: of("brand", "images"),
    icons: of("icons"),
    videos: of("video"),
    fonts: of("fonts"),
    sources: media.filter((m) => m.placement === "sources"),
  };
}

const baseName = (path: string) => path.split("/").pop() ?? path;

export function fileTitle(media: Pick<StyleMedia, "title" | "path">): string {
  return media.title ?? baseName(media.path);
}

/** "PNG", from the file's name. */
export function fileKind(path: string): string {
  return (baseName(path).split(".").pop() ?? "").toUpperCase();
}

/** What the page leaves out: "Not listed: drawings that are part of the program
 *  itself, and 3 test or documentation pictures". */
export function notListed(excluded: readonly StyleExclusion[]): string {
  const research = excluded.some((e) => e.reason === "research_output");
  const files = excluded.reduce((sum, e) => sum + e.files, 0);
  const own = "Not listed: drawings that are part of the program itself";
  if (files === 0) return `${own}.`;
  return `${own}, and ${files} ${research ? "test, research" : "test"} or documentation ${files === 1 ? "picture" : "pictures"}.`;
}

/** What a library gives, in one sentence's subject. */
export function libraryTitle(library: StyleLibrary): string {
  return library.kind === "icons"
    ? `Icons from ${library.name}`
    : `The typeface ${library.name}`;
}

/** Why a file could not be shown, after "This picture could not be shown." */
export function whyNotShown(reason: string | null): string {
  switch (reason) {
    case "hash_mismatch":
      return "The file is not the one that was recorded.";
    case "missing":
      return "The file is no longer there.";
    case "lfs_pointer":
      return "The file itself is kept somewhere this page cannot read.";
    case "symlink":
      return "It only points to another file.";
    case "too_large":
      return "The file is too large to show here.";
    case "not_media":
      return "It is not the kind of file its name says.";
    case "not_named":
      return "The product no longer uses it.";
    case "unsafe_svg":
      return "The drawing holds something that a picture should not hold.";
    case "no_viewer":
      return "Browsers cannot show this kind of file.";
    case "too_slow":
      return "It is taking too long to load.";
    default:
      return "The service that holds it is not answering right now.";
  }
}

// ---------------------------------------------------------------------------
// Typefaces
// ---------------------------------------------------------------------------

/** Where a typeface's letters come from, which decides what the page can show:
 *  a font file of the product, a library that loads it, or only the device. */
export type TypefaceSource =
  | { from: "file"; file: StyleMedia }
  | { from: "elsewhere" }
  | { from: "device" };

export function typefaceSource(
  typeface: Pick<StyleTypeface, "files" | "library">,
  media: readonly StyleMedia[]
): TypefaceSource {
  const files = typeface.files.flatMap(
    (path) => media.find((m) => m.path === path && m.type === "font") ?? []
  );
  const upright = files.filter((f) => !/italic|oblique/i.test(f.path));
  const file =
    upright.find((f) => /regular|variable|\[/i.test(f.path)) ??
    upright[0] ??
    files[0];
  if (file) return { from: "file", file };
  return typeface.files.length > 0 || typeface.library
    ? { from: "elsewhere" }
    : { from: "device" };
}

export const SAMPLE_ELSEWHERE =
  "Sample not available — this typeface is loaded from elsewhere";
export const SAMPLE_DEVICE =
  "No sample — used only where the reader’s device has it";

// ---------------------------------------------------------------------------
// Everything else the look records
// ---------------------------------------------------------------------------

/** Colours a product uses beside its main ones, by what they are for. */
export function otherColours(
  look: StyleLook,
  leaves: readonly StyleLeaf[]
): { title: string; colours: StyleLeaf[] }[] {
  const main = new Set(look.main_colours.map((c) => c.path));
  const groups = new Map<string, StyleLeaf[]>();
  for (const leaf of leaves) {
    if (leaf.group !== "color" || leaf.state === "none" || main.has(leaf.path))
      continue;
    const title = inWords(leaf.path.split(".")[1] ?? "Other");
    groups.set(title, [...(groups.get(title) ?? []), leaf]);
  }
  return [...groups].map(([title, colours]) => ({ title, colours }));
}

export type DesignerKind = "spacing" | "corners" | "shadows" | "movement";

export interface DesignerDetail {
  kind: DesignerKind;
  title: string;
  values: { path: string; label: string; css: string }[];
  /** Nobody has decided all of it yet. */
  undecided: boolean;
}

/** Spacing, corners, shadows and movement, for a designer who asks. */
export function designerDetails(
  leaves: readonly StyleLeaf[]
): DesignerDetail[] {
  const kindOf = (leaf: StyleLeaf): DesignerKind | null => {
    if (leaf.group === "motion")
      return leaf.css && !["duration", "cubicBezier"].includes(leaf.type ?? "")
        ? null
        : "movement";
    if (leaf.group !== "space") return null;
    if (/^space\.radius\b/.test(leaf.path)) return "corners";
    if (leaf.type === "shadow" || /^space\.depth\b/.test(leaf.path))
      return "shadows";
    return "spacing";
  };
  const label = (leaf: StyleLeaf, kind: DesignerKind) => {
    const words = leaf.path.split(".").slice(1);
    // Movement needs both words: "Duration fast", "Easing enter".
    const own = kind === "movement" ? words : words.slice(-1);
    return inWords(own.join(" ").replace(/^(\d+)-(\d+)$/, "$1.$2"));
  };
  const titles: Record<DesignerKind, string> = {
    spacing: "Spacing",
    corners: "Corners",
    shadows: "Shadows",
    movement: "Movement",
  };
  return (Object.keys(titles) as DesignerKind[]).map((kind) => {
    const own = leaves.filter((l) => kindOf(l) === kind && l.state !== "none");
    return {
      kind,
      title: titles[kind],
      undecided: own.length === 0 || own.some((l) => isNotDecided(l.state)),
      values: own
        .flatMap((l) =>
          l.css ? { path: l.path, label: label(l, kind), css: l.css } : []
        )
        .sort((a, b) =>
          kind === "spacing" || kind === "corners"
            ? parseFloat(a.css) - parseFloat(b.css)
            : 0
        ),
    };
  });
}

/** "glow-primary" and "subtleBg" as words. */
export function inWords(segment: string): string {
  const words = segment
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[-_]+/g, " ")
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
