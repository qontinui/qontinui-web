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

/** What every look is made of. design-kit writes all five. */
const PARTS: Readonly<Record<StyleLookPart["part"], string>> = {
  logo: "logo",
  main_colours: "main colours",
  typeface: "typeface",
  interface_colours: "interface colours",
  code_typeface: "code typeface",
};

/** The parts a look says nothing about. Not known is not decided. */
function notKnownParts(look: StyleLook): string[] {
  const said = new Set<string>(look.parts.map((p) => p.part));
  return Object.entries(PARTS).flatMap(([part, name]) =>
    said.has(part) ? [] : [name]
  );
}

/** Whether somebody has decided every part, as far as the look says. */
function isDecided(look: StyleLook): boolean {
  return undecidedParts(look).length === 0 && notKnownParts(look).length === 0;
}

export function notKnownSentence(look: StyleLook): string | null {
  const names = notKnownParts(look);
  return names.length > 0
    ? `Not known whether decided: ${names.join(", ")}.`
    : null;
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

/** The words for a part that its name does not explain. */
const PART_MEANS: Partial<Record<StyleLookPart["part"], string>> = {
  interface_colours: "buttons, links and input fields",
  code_typeface: "program code",
};

/** Under the list, whose rows have no room to explain a name. */
export const PARTS_MEAN =
  "Interface colours are for buttons, links and input fields. The code typeface is for program code.";

/** Whether one of the rows names a part that {@link PARTS_MEAN} explains. */
export function namesAPartToExplain(apps: readonly StyleApp[]): boolean {
  const names = Object.keys(PART_MEANS).map(
    (part) => PARTS[part as StyleLookPart["part"]]
  );
  return apps.some(
    ({ look }) =>
      look && names.some((name) => undecidedSummary(look).includes(name))
  );
}

/** "Code typeface (program code)", where a part is named for the first time. */
export function partExplained(part: StyleLookPart): string {
  const means = PART_MEANS[part.part];
  return means ? `${part.name} (${means})` : part.name;
}

/** The kinds of app that are always shown in a browser. Vite also builds the
 *  window of a desktop app, so it is not one of them. */
const IN_A_BROWSER: ReadonlySet<string> = new Set([
  "next",
  "docusaurus",
  "static",
  "browser-extension",
]);

/** design-kit 0.5.0 says "the browser's own colours" of every kind of app.
 *  Only that very text is changed; any other is the product's own. */
function ownColours(standsIn: string, framework?: string | null): string {
  const old = /^the browser's own colours( where none is decided)?$/.exec(
    standsIn
  );
  if (!old || IN_A_BROWSER.has(framework ?? "")) return standsIn;
  const whose = framework === "expo" ? "device" : "system";
  return `the ${whose}'s own colours${old[1] ?? ""}`;
}

/** What a reader sees where a part is not decided: "the name is shown instead",
 *  "shown in Geist for now". */
export function shownInstead(
  part: StyleLookPart,
  framework?: string | null
): string {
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
      return `shown in ${standsIn ? ownColours(standsIn, framework) : "the colours in use today"}`;
  }
}

/** One undecided part as a whole sentence, for the product's page. */
export function undecidedSentence(
  part: StyleLookPart,
  framework?: string | null
): string {
  if (part.part === "logo" && part.values.length === 0)
    return `No logo decided yet — ${shownInstead(part)}`;
  return `${partExplained(part)} — ${shownInstead(part, framework)}`;
}

/** The undecided parts by name, for one row of the list. */
export function undecidedSummary(look: StyleLook): string {
  const undecided = undecidedParts(look).map((p) => p.name.toLowerCase());
  const notKnown = notKnownParts(look);
  const said = [
    ...(undecided.length > 0 ? [`Not decided: ${undecided.join(", ")}`] : []),
    ...(notKnown.length > 0 ? [`Not known: ${notKnown.join(", ")}`] : []),
  ];
  return said.join(". ") || "Every part of the look is decided";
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

/** Products with something undecided first, then those of which something is not
 *  known, then the rest; each group by name. */
export function inListOrder(apps: readonly StyleApp[]): StyleApp[] {
  const rank = ({ look }: StyleApp) =>
    look && undecidedParts(look).length > 0
      ? 0
      : look && isDecided(look)
        ? 2
        : 1;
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

/** How many of a total are in a state, and the words for one and for many. */
type Share = [n: number, one: string, many: string];

/** "6 products: 2 have undecided parts and 4 have a fully decided look." The
 *  numbers always add up to the one in front. */
function sumUp(subject: string, total: number, shares: Share[]): string {
  const some = shares.filter(([n]) => n > 0);
  const [only] = some;
  const said =
    only && some.length === 1
      ? total === 1
        ? `it ${only[1]}`
        : `all ${only[2]}`
      : list.format(
          some.map(([n, one, many]) => `${n} ${n === 1 ? one : many}`)
        );
  return `${subject}: ${said}.`;
}

/** "10 products: 8 have undecided parts and 2 have no recorded style." `more`:
 *  a repository has not been read yet, so there may be more products. */
export function listSummary(apps: readonly StyleApp[], more: boolean): string {
  const looks = apps.flatMap((a) => (a.look ? [a.look] : []));
  const undecided = looks.filter((l) => undecidedParts(l).length > 0).length;
  const decided = looks.filter(isDecided).length;
  const missing = apps.filter((a) => a.state === "not_recorded").length;
  const coming = apps.filter(isComing).length;
  return sumUp(
    `${count(apps.length, "product", "products")}${more ? " so far" : ""}`,
    apps.length,
    [
      [undecided, "has undecided parts", "have undecided parts"],
      // "Decided" alone reads as "cleared for use", which nobody has said.
      [decided, "has a fully decided look", "have a fully decided look"],
      [
        looks.length - undecided - decided,
        "is not fully known",
        "are not fully known",
      ],
      [missing, "has no recorded style", "have no recorded style"],
      [coming, "is still being collected", "are still being collected"],
      [
        apps.length - looks.length - missing - coming,
        "could not be read",
        "could not be read",
      ],
    ]
  );
}

/** Nothing went wrong with it: it has not been read yet, or somebody has just
 *  changed it and the new version comes in some minutes. */
function isBeingRead(repo: StyleList["unread"][number]): boolean {
  return (
    repo.state === "reading" ||
    (repo.state === "outdated" && repo.reason === "behind")
  );
}

const TRIED_AGAIN = "The page tries again by itself.";

/** What to say when some repositories could not tell whether they hold a
 *  product. One may hold none or several, so they are not in the number of
 *  products. Nobody outside the team has heard of a repository. */
export function unreadSummary(unread: StyleList["unread"]): string {
  const reading = unread.filter(isBeingRead).length;
  const failed = unread.length - reading;
  const said = [
    ...(reading > 0
      ? [`${count(reading, "source is", "sources are")} still being collected`]
      : []),
    ...(failed > 0
      ? [
          `${reading > 0 ? failed : count(failed, "source", "sources")} could not be read`,
        ]
      : []),
  ];
  return `Some products may be missing: ${list.format(said)}. ${TRIED_AGAIN}`;
}

/** The repositories by name, for the team. */
export function unreadNames(unread: StyleList["unread"]): string {
  const names = (of: StyleList["unread"]) =>
    list.format(
      of.map((r) => r.repo.split("/").pop() ?? r.repo).sort(byName.compare)
    );
  const reading = unread.filter(isBeingRead);
  const failed = unread.filter((r) => !isBeingRead(r));
  return [
    ...(reading.length > 0
      ? [`Still being collected: ${names(reading)}.`]
      : []),
    ...(failed.length > 0 ? [`Could not be read: ${names(failed)}.`] : []),
  ].join(" ");
}

// ---------------------------------------------------------------------------
// A product's state and how new it is
// ---------------------------------------------------------------------------

export const NOT_RECORDED = "No style recorded yet. The team adds it.";
export const COULD_NOT_READ = `We could not read this one. ${TRIED_AGAIN}`;
const COMING = `We are still collecting this one. ${TRIED_AGAIN}`;
/** As for one product, of the whole list. Also what a reader sees where the service that
 *  collects the styles does not know the question yet: never "not recorded". */
export const COULD_NOT_READ_ANY = `We could not read the styles. ${TRIED_AGAIN}`;
export const STILL_COLLECTING = `We are still collecting this. ${TRIED_AGAIN}`;
export const NOT_SHARED = "The team has not shared this with you.";
export const SEEN_ONLINE = "What people see online can be older.";

/** The service had no room for the product's style and reads it again by
 *  itself, so it is late and not unreadable. */
function isComing(app: Pick<StyleApp, "state" | "reason">): boolean {
  return app.state === "unreadable" && app.reason === "no_room";
}

/** The sentence for a product with no style to show. */
export function stateSentence(app: Pick<StyleApp, "state" | "reason">): string {
  return app.state === "not_recorded"
    ? NOT_RECORDED
    : isComing(app)
      ? COMING
      : COULD_NOT_READ;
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

/** Whether what is shown is known to be the newest version, and the day that
 *  version was made. */
export function versionOf(app: Pick<StyleApp, "mirror" | "commit_time">): {
  newest: boolean;
  date: string | null;
} {
  return {
    newest: app.mirror.state === "current",
    date: app.commit_time ? styleDate(parseISO(app.commit_time)) : null,
  };
}

export function maybeChanged(date: string | null): string {
  return date
    ? `Version of ${date}; it may have changed since.`
    : "It may have changed.";
}

/** The product page's line under the name, before {@link SEEN_ONLINE}. */
export function versionSentence(
  app: Pick<StyleApp, "mirror" | "commit_time">
): string {
  const { newest, date } = versionOf(app);
  return newest
    ? `From the newest version${date ? `, ${date}` : ""}.`
    : maybeChanged(date);
}

// ---------------------------------------------------------------------------
// Files: what they are for, the right to use them, and AI
// ---------------------------------------------------------------------------

/** The licences under which anyone may use a work, in a business as well, and
 *  their names. Each asks something, if only to keep its notice: the font one
 *  also forbids selling the font alone. A licence that is not here is never
 *  called free. */
const FREE_WITH_CONDITIONS: ReadonlyMap<string, string> = new Map([
  ["MIT", "MIT License"],
  ["ISC", "ISC License"],
  ["BSD-2-Clause", "BSD 2-Clause License"],
  ["BSD-3-Clause", "BSD 3-Clause License"],
  ["Zlib", "zlib License"],
  ["Apache-2.0", "Apache License 2.0"],
  ["MPL-2.0", "Mozilla Public License 2.0"],
  ["OFL-1.1", "SIL Open Font License"],
  ["CC-BY-3.0", "Creative Commons Attribution 3.0"],
  ["CC-BY-4.0", "Creative Commons Attribution 4.0"],
  ["CC-BY-SA-3.0", "Creative Commons Attribution-ShareAlike 3.0"],
  ["CC-BY-SA-4.0", "Creative Commons Attribution-ShareAlike 4.0"],
]);

/** These ask nothing of who uses the work. */
const FREE: ReadonlyMap<string, string> = new Map([
  ["CC0-1.0", "Creative Commons Zero"],
  ["Unlicense", "Unlicense"],
  ["0BSD", "BSD Zero Clause License"],
  ["MIT-0", "MIT No Attribution"],
]);

type Rights = Pick<StyleMedia, "licence" | "licence_note">;

export const RIGHT_NOT_KNOWN = "Right of use not known";

export function rightOfUse({ licence, licence_note: note }: Rights): string {
  if (licence === "unknown") return RIGHT_NOT_KNOWN;
  // The record says who made it, and no more of who owns it.
  if (licence === "own") return "Made for this product";
  if (licence === "commercial")
    return `Licensed: ${note ?? "the terms are not recorded"}`;
  const free = FREE.get(licence);
  if (free) return `Free to use (${free})`;
  const withConditions = FREE_WITH_CONDITIONS.get(licence);
  if (withConditions) return `Free to use, with conditions (${withConditions})`;
  return `Licensed: ${note ?? licence}`;
}

/** The right to use the logo, which stands beside its download. The logo is
 *  one of the product's files; for one that is not, nobody wrote it down. */
export function logoRight(
  logo: Pick<NonNullable<StyleApp["logo"]>, "path">,
  media: readonly StyleMedia[]
): string {
  const file = media.find((m) => m.path === logo.path);
  return file ? rightOfUse(file) : RIGHT_NOT_KNOWN;
}

export const AI_NOT_KNOWN = "Not known whether AI was used";

export function useOfAi(made: boolean | null | undefined): string {
  return made === true
    ? "Made with AI"
    : made === false
      ? "Made without AI"
      : AI_NOT_KNOWN;
}

/** Only when something is not known. Nobody asks of a typeface or a library
 *  whether AI made it, so the second sentence counts neither. */
export function rightsNotices(
  files: readonly Pick<StyleMedia, "licence" | "ai_generated" | "category">[],
  libraries: readonly Pick<StyleLibrary, "licence">[]
): string[] {
  const all = [...files, ...libraries];
  const noRight = all.filter((i) => i.licence === "unknown").length;
  const seen = files.filter((f) => f.category !== "fonts");
  const noAi = seen.filter((f) => f.ai_generated == null).length;
  return [
    ...(noRight > 0
      ? [
          `${RIGHT_NOT_KNOWN} for ${noRight} of ${count(all.length, "item", "items")}.`,
        ]
      : []),
    ...(noAi > 0
      ? [
          `${AI_NOT_KNOWN} for ${noAi} of ${count(seen.length, "picture, icon or video", "pictures, icons and videos")}.`,
        ]
      : []),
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

/** The server has the file only later, and asking again brings it. */
export function isStillLoading(error: unknown): error is StyleRequestError {
  return (
    error instanceof StyleRequestError &&
    (error.code === "style_file_still_loading" ||
      error.code === "style_still_reading")
  );
}

/** Why a request for a file failed, as a word for {@link whyNotShown}; null
 *  when nobody knows more than that it did. */
export function fileReason(error: unknown): string | null {
  if (!(error instanceof StyleRequestError)) return null;
  switch (error.code) {
    case "style_file_not_shown":
      return error.reason;
    case "style_file_not_named":
      return "not_named";
    case "style_not_recorded":
      return "not_recorded";
    case "style_product_not_found":
      return "no_product";
    case "not_shared_with_you":
      return "not_shared";
    default:
      return null;
  }
}

/** A drawing in which the page found a script, an event handler or an outside
 *  address. It neither shows it nor hands it on. */
export const UNSAFE = "unsafe_svg";
/** A drawing that the page cannot judge. It may hold one of those all the same,
 *  so nothing here calls it fine. */
export const UNCHECKED = "unchecked_svg";

/** What stands in the place of a file: "This picture could not be shown." with
 *  the reason, or what the page says of a drawing it does not accept. */
export function notShown(what: string, reason: string | null): string {
  switch (reason) {
    case UNSAFE:
      return "This file holds something that a picture should not hold. Ask the team for a clean file.";
    case UNCHECKED:
      return "This page could not check this file. Open it only if you trust the team that made it.";
    default:
      return `${what} could not be shown. ${whyNotShown(reason)}`;
  }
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
    case "not_recorded":
      return "No style is recorded for this product today.";
    case "no_product":
      return "This project has no such product.";
    case "not_shared":
      return NOT_SHARED;
    case "unusable_hash":
      return "The product’s own list does not say which file it is.";
    case "no_letters":
      return "It has no letters for this line.";
    case "no_playback":
      return "This browser cannot play it.";
    case "no_viewer":
      return "Browsers cannot show this kind of file.";
    case "too_slow":
      return "It is taking too long to load.";
    case null:
      return "The service that holds it is not answering right now.";
    default:
      // A word that is newer than this page.
      return "We could not read it.";
  }
}

/** Reasons that asking again cannot change. */
const SETTLED: ReadonlySet<string> = new Set([
  "hash_mismatch",
  "missing",
  "lfs_pointer",
  "symlink",
  "too_large",
  "not_media",
  "not_named",
  "not_recorded",
  "no_product",
  "not_shared",
  "unusable_hash",
  UNSAFE,
  UNCHECKED,
  "no_letters",
  "no_playback",
  "no_viewer",
]);

export const mayRetry = (reason: string | null) => !SETTLED.has(reason ?? "");

// ---------------------------------------------------------------------------
// Typefaces
// ---------------------------------------------------------------------------

/** The typefaces this site loads for itself, all from Google Fonts
 *  (`app/layout.tsx` and the Overview's own layout). */
const SITE_TYPEFACES: readonly string[] = ["Geist", "Geist Mono", "Newsreader"];

/** Where the page takes a typeface's letters from: a font file of the product,
 *  or this site's copy of the very same typeface. It has none of a typeface that
 *  the product loads from elsewhere, or that only some devices have. */
export type TypefaceSource =
  | { from: "file"; file: StyleMedia }
  | { from: "site"; family: string }
  | { from: "nowhere" };

export function typefaceSource(
  typeface: Pick<StyleTypeface, "family" | "files" | "library">,
  media: readonly StyleMedia[],
  libraries: readonly StyleLibrary[]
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
  // One name is not one typeface: the provider has to be the same as well.
  const hosted = libraries.find(
    (l) =>
      l.kind === "font" &&
      l.name === typeface.library &&
      l.family === typeface.family &&
      l.provider === "google-fonts"
  );
  const family = SITE_TYPEFACES.find((name) => name === hosted?.family);
  return family ? { from: "site", family } : { from: "nowhere" };
}

export const NO_SAMPLE = "We cannot show a sample here.";

// ---------------------------------------------------------------------------
// Everything else the look records
// ---------------------------------------------------------------------------

const COLOUR =
  "(?:#(?:[\\da-f]{3,4}|[\\da-f]{6}|[\\da-f]{8})|(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\\((?!\\s*from\\b)[\\w\\s.,%/+-]*\\)|white|black|transparent)";
const LITERAL_COLOUR = new RegExp(`^${COLOUR}$`, "i");

/** Whether a recorded value is a colour by itself. `var(--primary)` and
 *  `currentColor` would be painted in this site's own colours. */
export function isLiteralColour(value: string): boolean {
  return LITERAL_COLOUR.test(value.trim());
}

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

const LENGTH = "[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)(?:px|rem|em|%)?";
const LITERAL_LENGTH = new RegExp(`^${LENGTH}$`, "i");
const LITERAL_CORNERS = new RegExp(
  `^${LENGTH}(?:(?:\\s+|\\s*/\\s*)${LENGTH})*$`,
  "i"
);
/** With a colour of its own: without one it takes this site's. */
const LITERAL_SHADOW = new RegExp(
  `^(?:inset\\s+)?(?:${COLOUR}\\s+)?${LENGTH}(?:\\s+${LENGTH}){1,3}(?:\\s+${COLOUR})?(?:\\s+inset)?$`,
  "i"
);

/** Whether a recorded value can be drawn as the product has it. Any other value
 *  would take something of this site. */
export function isDrawable(kind: DesignerKind, css: string): boolean {
  const value = css.trim();
  switch (kind) {
    case "spacing":
      return LITERAL_LENGTH.test(value);
    case "corners":
      return LITERAL_CORNERS.test(value);
    case "shadows":
      // The commas between shadows, not those inside a colour.
      return value
        .split(/\s*,\s*(?![^(]*\))/)
        .every(
          (one) => LITERAL_SHADOW.test(one) && new RegExp(COLOUR, "i").test(one)
        );
    case "movement":
      return false;
  }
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
