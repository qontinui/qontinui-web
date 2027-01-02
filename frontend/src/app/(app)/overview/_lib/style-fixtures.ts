/**
 * Invented products for the Style page's tests: no project's own record is
 * copied here. Shapes are the generated ones of `GET /api/v1/overview/style`,
 * and the looks follow what design-kit writes into `design/compiled.json`.
 */

import type {
  StyleApp,
  StyleCompiled,
  StyleLeaf,
  StyleLibrary,
  StyleList,
  StyleLook,
  StyleLookPart,
  StyleMainColour,
  StyleMedia,
  StyleProduct,
  StyleTypeface,
} from "./style-api";

export const AS_OF = "2027-01-02T12:00:00Z";
export const TENANT = "00000000-0000-4000-8000-00000000000a";

export const sha = (digit: string) => digit.repeat(64);

const PART_NAMES: Record<StyleLookPart["part"], string> = {
  logo: "Logo",
  main_colours: "Main colours",
  typeface: "Typeface",
  interface_colours: "Interface colours",
  code_typeface: "Code typeface",
};

export function part(
  id: StyleLookPart["part"],
  over: Partial<StyleLookPart> = {}
): StyleLookPart {
  return {
    part: id,
    name: PART_NAMES[id],
    state: "decided",
    values: [],
    leaves: [],
    stands_in: null,
    reason: null,
    ...over,
  };
}

export const colour = (
  name: string,
  value: string | null,
  over: Partial<StyleMainColour> = {}
): StyleMainColour => ({
  path: `color.brand.${name.toLowerCase().replaceAll(" ", "-")}`,
  name,
  used_for: `Where ${name.toLowerCase()} is used`,
  state: "decided",
  value,
  ...over,
});

export const typeface = (over: Partial<StyleTypeface> = {}): StyleTypeface => ({
  path: "type.family.sans",
  part: "typeface",
  state: "decided",
  family: "Inter",
  value: "Inter, sans-serif",
  files: [],
  library: null,
  stands_in: null,
  ...over,
});

export const leaf = (
  path: string,
  css: string | null,
  over: Partial<StyleLeaf> = {}
): StyleLeaf => ({
  path,
  group: path.split(".")[0] ?? "",
  type: "color",
  state: "decided",
  css,
  stands_in: null,
  reason: null,
  ...over,
});

export const media = (
  path: string,
  over: Partial<StyleMedia> = {}
): StyleMedia => ({
  path,
  placement: "media_root",
  category: "images",
  type: "picture",
  content_type: "image/png",
  sha256: sha("a"),
  bytes: 2048,
  title: null,
  used_for: null,
  alt: null,
  decorative: false,
  origin: "created",
  licence: "own",
  licence_note: null,
  ai_generated: false,
  role: null,
  family: null,
  ...over,
});

export const library = (over: Partial<StyleLibrary> = {}): StyleLibrary => ({
  kind: "icons",
  name: "lucide",
  used_for: "The icons of the console",
  origin: "vendored",
  licence: "ISC",
  licence_note: null,
  ai_generated: false,
  family: null,
  ...over,
});

/** Everything decided. */
export const DECIDED: StyleLook = {
  parts: [
    part("logo", { values: ["public/media/brand/logo.svg"] }),
    part("main_colours", { values: ["#336699", "#ffcc00"] }),
    part("typeface", { values: ["Inter"] }),
    part("interface_colours", { values: ["#336699"] }),
    part("code_typeface", { state: "none", reason: "It shows no code." }),
  ],
  main_colours: [colour("Blue", "#336699"), colour("Sun", "#ffcc00")],
  typefaces: [typeface()],
};

/** All five parts undecided, each in one of the ways a part can be. */
export const UNDECIDED: StyleLook = {
  parts: [
    part("logo", { state: "undecided" }),
    part("main_colours", {
      state: "undecided",
      stands_in: "the interface colours",
    }),
    part("typeface", { state: "in_use", values: ["Geist"] }),
    part("interface_colours", { state: "in_use", values: ["#101010"] }),
    part("code_typeface", { state: "undecided", stands_in: "Geist Mono" }),
  ],
  main_colours: [],
  typefaces: [
    typeface({ state: "in_use", family: "Geist", library: "next/font" }),
    typeface({
      path: "type.family.mono",
      part: "code_typeface",
      state: "undecided",
      family: null,
      value: null,
      stands_in: "Geist Mono",
    }),
  ],
};

/** A logo that the product ships and nobody has decided on. */
export const LOGO_IN_USE: StyleLook = {
  ...DECIDED,
  parts: DECIDED.parts.map((p) =>
    p.part === "logo"
      ? { ...p, state: "in_use", stands_in: "the logo in use today" }
      : p
  ),
};

export function app(id: string, over: Partial<StyleApp> = {}): StyleApp {
  return {
    app_id: id,
    name: id.charAt(0).toUpperCase() + id.slice(1),
    name_source: "declared",
    repo: `example/${id}`,
    root: "design",
    state: "recorded",
    reason: null,
    detail: null,
    commit: "c".repeat(40),
    commit_time: "2026-12-20T09:00:00Z",
    mirror: { state: "current", fetched_seconds_ago: 60 },
    look: DECIDED,
    logo: null,
    ...over,
  };
}

export const unrecorded = (id: string, over: Partial<StyleApp> = {}) =>
  app(id, {
    state: "not_recorded",
    look: null,
    root: null,
    name_source: "repository",
    ...over,
  });

export const styles = (
  apps: StyleApp[],
  over: Partial<StyleList> = {}
): StyleList => ({
  tenant_id: TENANT,
  as_of: AS_OF,
  apps,
  unread: [],
  repos: { owned: apps.length, read: apps.length, without_app: 0 },
  ...over,
});

export const compiled = (over: Partial<StyleCompiled> = {}): StyleCompiled => ({
  name: "shop",
  title: "Shop",
  framework: "nextjs",
  look: DECIDED,
  leaves: [],
  media: [],
  media_recorded: true,
  libraries: [],
  excluded: [],
  ...over,
});

export const product = (
  of: StyleApp,
  style: StyleCompiled | null = compiled()
): StyleProduct => ({
  tenant_id: TENANT,
  app: of,
  compiled: style && { ...style, look: of.look ?? style.look },
});

/** What the page specs `specs/pages/overview-style*` stub the two reads with;
 *  `style/spec.test.tsx` holds them to these. */
export const SPEC_STYLES: StyleList = styles(
  [
    app("atlas"),
    app("boat", { look: UNDECIDED }),
    unrecorded("mill"),
    app("lamp", {
      state: "unreadable",
      reason: "compiled_unparseable",
      look: null,
    }),
  ],
  { unread: [{ repo: "example/new", state: "reading" }] }
);

export const SPEC_PRODUCT_ID = "spec-ci-product";
export const SPEC_PRODUCT: StyleProduct = product(
  app(SPEC_PRODUCT_ID, {
    name: "Boat",
    look: {
      ...UNDECIDED,
      parts: UNDECIDED.parts.map((p) =>
        p.part === "main_colours"
          ? { ...DECIDED.parts[1]!, state: "in_use" }
          : p
      ),
      main_colours: [
        colour("Blue", "#336699", { state: "in_use" }),
        colour("Sun", "#ffcc00"),
      ],
    },
  }),
  compiled({
    libraries: [
      library(),
      library({
        kind: "font",
        name: "next/font",
        family: "Geist",
        licence: "unknown",
        ai_generated: null,
      }),
    ],
    leaves: [
      leaf("color.role.accent", "#aa0000"),
      leaf("space.scale.1", "4px", { type: "dimension" }),
    ],
    excluded: [{ reason: "documentation", files: 3 }],
  })
);
