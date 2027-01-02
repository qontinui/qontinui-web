import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  designerDetails,
  fileReason,
  groupFiles,
  inListOrder,
  isLiteralColour,
  PARTS_MEAN,
  isDrawable,
  isStillLoading,
  listSummary,
  logoRight,
  mayRetry,
  namesAPartToExplain,
  notShown,
  notKnownSentence,
  notListed,
  otherColours,
  partExplained,
  refusalSentence,
  rightOfUse,
  rightsNotices,
  sharedNames,
  shownInstead,
  stateSentence,
  typefaceSource,
  typefaceSummary,
  undecidedSentence,
  undecidedSummary,
  unreadNames,
  unreadSummary,
  useOfAi,
  versionOf,
  versionSentence,
  whyNotShown,
} from "./style";
import { StyleRequestError } from "./style-api";
import {
  DECIDED,
  UNDECIDED,
  app,
  leaf,
  library,
  media,
  part,
  typeface,
  unrecorded,
} from "./style-fixtures";

describe("what is not decided", () => {
  it("names what stands in for each part, in the plan's words", () => {
    expect(UNDECIDED.parts.map((p) => undecidedSentence(p))).toEqual([
      "No logo decided yet — the name is shown instead",
      "Main colours — shown in the interface colours",
      "Typeface — shown in Geist for now",
      "Interface colours (buttons, links and input fields) — shown in the colours in use today",
      "Code typeface (program code) — shown in Geist Mono for now",
    ]);
  });

  it("says a value that is in use but undecided is not decided", () => {
    const used = part("logo", { state: "in_use", values: ["logo.png"] });
    expect(undecidedSentence(used)).toBe("Logo — one is in use for now");
    const parts = DECIDED.parts.map((p) => (p.part === "logo" ? used : p));
    expect(undecidedSummary({ ...DECIDED, parts })).toBe("Not decided: logo");
  });

  it("does not call a part decided that the look says nothing about", () => {
    const without = (...missing: string[]) => ({
      ...DECIDED,
      parts: DECIDED.parts.filter((p) => !missing.includes(p.part)),
    });
    expect(notKnownSentence(DECIDED)).toBeNull();
    const some = without("typeface", "code_typeface");
    expect(undecidedSummary(some)).toBe("Not known: typeface, code typeface");
    expect(notKnownSentence(some)).toBe(
      "Not known whether decided: typeface, code typeface."
    );
    const none = { ...DECIDED, parts: [] };
    expect(undecidedSummary(none)).toBe(
      "Not known: logo, main colours, typeface, interface colours, code typeface"
    );
    expect(
      undecidedSummary({ ...none, parts: [part("logo", { state: "in_use" })] })
    ).toBe(
      "Not decided: logo. Not known: main colours, typeface, interface colours, code typeface"
    );
    // ... and neither do the list's order and its count.
    const odd = app("aaa", { look: some });
    expect(inListOrder([app("atlas"), odd]).map((a) => a.app_id)).toEqual([
      "aaa",
      "atlas",
    ]);
    expect(listSummary([app("atlas"), odd], false)).toBe(
      "2 products: 1 has a fully decided look and 1 is not fully known."
    );
  });

  it("explains the two parts whose names do not", () => {
    expect(
      undecidedSentence(part("interface_colours", { state: "in_use" }))
    ).toBe(
      "Interface colours (buttons, links and input fields) — shown in the colours in use today"
    );
    expect(partExplained(part("code_typeface"))).toBe(
      "Code typeface (program code)"
    );
    expect(partExplained(part("typeface"))).toBe("Typeface");
  });

  it.each([
    ["next", "the browser's own colours"],
    ["browser-extension", "the browser's own colours"],
    ["expo", "the device's own colours"],
    ["tauri-html", "the system's own colours"],
    ["vite", "the system's own colours"],
    [null, "the system's own colours"],
  ])("says whose colours a %s app falls back to", (framework, whose) => {
    const shown = (stands_in: string) =>
      shownInstead(
        part("interface_colours", { state: "undecided", stands_in }),
        framework
      );
    expect(shown("the browser's own colours")).toBe(`shown in ${whose}`);
    expect(shown("the browser's own colours where none is decided")).toBe(
      `shown in ${whose} where none is decided`
    );
    // Any other words are the product's own.
    for (const own of [
      "the browser's own colours on the welcome page",
      "the window's own colours",
    ])
      expect(shown(own)).toBe(`shown in ${own}`);
  });

  it("does not call a part the product has no use for undecided", () => {
    expect(undecidedSummary(DECIDED)).toBe("Every part of the look is decided");
  });

  it("reads a stylesheet's word for the device's own typeface as that", () => {
    const own = part("typeface", {
      state: "in_use",
      values: ["-apple-system", "BlinkMacSystemFont", "Segoe UI"],
    });
    expect(shownInstead(own)).toBe(
      "shown in the device’s own typeface and Segoe UI for now"
    );
    expect(typefaceSummary({ ...DECIDED, parts: [own] })).toBe(
      "The device’s own typeface and Segoe UI"
    );
  });
});

describe("the list", () => {
  const apps = [
    app("atlas"),
    app("zebra", { look: UNDECIDED }),
    unrecorded("mill"),
    app("lamp", { state: "unreadable", look: null }),
    app("boat", { look: UNDECIDED }),
  ];

  it("puts undecided products first, then the ones it cannot show", () => {
    expect(inListOrder(apps).map((a) => a.app_id)).toEqual([
      "boat",
      "zebra",
      "lamp",
      "mill",
      "atlas",
    ]);
  });

  it("puts every product in one count, and the counts add up to the total", () => {
    const summary = listSummary(apps, false);
    expect(summary).toBe(
      "5 products: 2 have undecided parts, 1 has a fully decided look, 1 has no recorded style, and 1 could not be read."
    );
    const [total, ...counts] = summary.match(/\d+/g)!.map(Number);
    expect(counts.reduce((a, b) => a + b)).toBe(total);
  });

  it("says it once where it is the same for all of them", () => {
    expect(listSummary([app("atlas"), app("boat")], false)).toBe(
      "2 products: all have a fully decided look."
    );
    expect(listSummary([unrecorded("mill")], true)).toBe(
      "1 product so far: it has no recorded style."
    );
  });

  it("tells products of the same name apart", () => {
    expect([
      ...sharedNames([
        app("a", { name: "X" }),
        app("b", { name: "X" }),
        app("c"),
      ]),
    ]).toEqual(["X"]);
  });

  it("explains its two odd names only where a row has one of them", () => {
    expect(PARTS_MEAN).toBe(
      "Interface colours are for buttons, links and input fields. The code typeface is for program code."
    );
    const open = (...parts: ReturnType<typeof part>[]) =>
      app("boat", {
        look: {
          ...DECIDED,
          parts: DECIDED.parts.map(
            (p) => parts.find((o) => o.part === p.part) ?? p
          ),
        },
      });
    const undecided = { state: "undecided" } as const;
    const rest = [app("atlas"), unrecorded("mill")];
    for (const odd of ["interface_colours", "code_typeface"] as const)
      expect(namesAPartToExplain([...rest, open(part(odd, undecided))])).toBe(
        true
      );
    expect(namesAPartToExplain([...rest, open(part("logo", undecided))])).toBe(
      false
    );
  });
});

describe("the repositories that could not say", () => {
  const outdated = (reason: string) => ({
    repo: `example/${reason}`,
    state: "outdated" as const,
    reason,
  });

  it("are a number for everyone, and names for the team", () => {
    const unread = [
      { repo: "example/new", state: "reading" as const },
      { repo: "example/well", state: "unreadable" as const },
      { repo: "example/mirror", state: "no_mirror" as const },
    ];
    expect(unreadSummary(unread)).toBe(
      "Some products may be missing: 1 source is still being collected and 2 could not be read. The page tries again by itself."
    );
    expect(unreadNames(unread)).toBe(
      "Still being collected: new. Could not be read: mirror and well."
    );
    expect(unreadSummary(unread.slice(1))).toBe(
      "Some products may be missing: 2 sources could not be read. The page tries again by itself."
    );
    expect(unreadNames(unread.slice(1))).toBe(
      "Could not be read: mirror and well."
    );
  });

  it("does not read a fresh push as a fault", () => {
    expect(unreadSummary([outdated("behind"), outdated("behind")])).toBe(
      "Some products may be missing: 2 sources are still being collected. The page tries again by itself."
    );
    expect(unreadNames([outdated("behind")])).toBe(
      "Still being collected: behind."
    );
  });

  it.each(["not_fresh", "absent", "commit_not_in_mirror"])(
    "says that an old reading could not be renewed: %s",
    (reason) => {
      expect(unreadSummary([outdated(reason)])).toBe(
        "Some products may be missing: 1 source could not be read. The page tries again by itself."
      );
    }
  );

  it("counts a product the service has no room for as still collected", () => {
    const late = app("late", {
      state: "unreadable",
      reason: "no_room",
      look: null,
    });
    expect(listSummary([app("atlas"), late], false)).toBe(
      "2 products: 1 has a fully decided look and 1 is still being collected."
    );
  });
});

describe("a colour by itself", () => {
  it.each([
    "#fff",
    "#FFFFFF80",
    "rgb(1, 2, 3)",
    "rgba(1 2 3 / 50%)",
    "hsl(120deg 50% 50%)",
    "oklch(0.7 0.1 200)",
    "color(display-p3 1 0 0)",
    "white",
  ])("is %s", (value) => expect(isLiteralColour(value)).toBe(true));

  it.each([
    "var(--primary)",
    "currentColor",
    "inherit",
    "Canvas",
    "rgb(var(--r), 0, 0)",
    "rgb(from currentColor r g b)",
    "color-mix(in srgb, red, blue)",
    "#12",
    "4px",
  ])("is not %s", (value) => expect(isLiteralColour(value)).toBe(false));
});

describe("how new it is", () => {
  const of = (state: string, ago: number | null) =>
    app("atlas", { mirror: { state, fetched_seconds_ago: ago } });

  it("gives the newest version its own date", () => {
    expect(versionSentence(of("current", 60))).toBe(
      "From the newest version, 20 Dec 2026."
    );
  });

  it("gives the version's date wherever it may have changed since", () => {
    // Looked at three days ago, which is not when this version was made; the
    // branch has moved on; and a state this page does not know.
    for (const older of [
      of("not_fresh", 3 * 86_400),
      of("behind", 60),
      of("something_new", null),
    ]) {
      expect(versionOf(older)).toEqual({ newest: false, date: "20 Dec 2026" });
      expect(versionSentence(older)).toBe(
        "Version of 20 Dec 2026; it may have changed since."
      );
    }
    expect(
      versionSentence({ mirror: { state: "absent" }, commit_time: null })
    ).toBe("It may have changed.");
  });
});

describe("one sentence for each state", () => {
  const refusal = (status: number, code: string) =>
    new StyleRequestError(status, code, null, null, "raw");

  it("never says 'not recorded' of something it could not read", () => {
    const missing = stateSentence({ state: "not_recorded" });
    expect(missing).toBe("No style recorded yet. The team adds it.");
    // The service has no room for it at the moment, and reads it again.
    expect(stateSentence({ state: "unreadable", reason: "no_room" })).toBe(
      "We are still collecting this one. The page tries again by itself."
    );
    for (const state of ["unreadable", "no_mirror"] as const)
      expect(stateSentence({ state })).toBe(
        "We could not read this one. The page tries again by itself."
      );
    for (const of of ["list", "product"] as const)
      expect(
        refusalSentence(refusal(503, "style_could_not_read"), of)
      ).not.toBe(missing);
  });

  it("has a sentence for each refusal", () => {
    expect(refusalSentence(refusal(503, "style_could_not_read"), "list")).toBe(
      "We could not read the styles. The page tries again by itself."
    );
    expect(
      refusalSentence(refusal(503, "style_still_reading"), "product")
    ).toBe("We are still collecting this. The page tries again by itself.");
    expect(refusalSentence(refusal(403, "not_shared_with_you"), "list")).toBe(
      "The team has not shared this with you."
    );
  });

  it("leaves a failure that is not the style's own to the Overview", () => {
    expect(
      refusalSentence(new TypeError("Failed to fetch"), "list")
    ).toBeNull();
    expect(refusalSentence(refusal(404, ""), "list")).toBeNull();
  });
});

describe("the right of use and AI", () => {
  const of = (licence: string, note: string | null = null) =>
    rightOfUse({ licence, licence_note: note });

  it("says each right in the plan's words", () => {
    expect(of("own")).toBe("Made for this product");
    expect(of("ISC")).toBe("Free to use, with conditions (ISC License)");
    expect(of("OFL-1.1")).toBe(
      "Free to use, with conditions (SIL Open Font License)"
    );
    expect(of("Zlib")).toBe("Free to use, with conditions (zlib License)");
    expect(of("commercial", "bought in 2026")).toBe("Licensed: bought in 2026");
    expect(of("unknown")).toBe("Right of use not known");
  });

  it("claims no conditions where a licence has none", () => {
    expect(of("CC0-1.0")).toBe("Free to use (Creative Commons Zero)");
  });

  it("knows the logo's right only when the product lists the file", () => {
    const logo = { path: "public/media/brand/logo.svg" };
    expect(logoRight(logo, [media(logo.path)])).toBe("Made for this product");
    expect(logoRight(logo, [media("other.svg")])).toBe(
      "Right of use not known"
    );
  });

  it("calls a licence free only when it is on the list", () => {
    for (const licence of [
      "CC-BY-NC-4.0",
      "BUSL-1.1",
      "PolyForm-Noncommercial-1.0.0",
      "UNLICENSED",
      "constructor",
    ])
      expect(of(licence)).toBe(`Licensed: ${licence}`);
    expect(of("LicenseRef-vendor", "no resale")).toBe("Licensed: no resale");
  });

  it("tells made, not made and not known apart", () => {
    expect([true, false, null, undefined].map(useOfAi)).toEqual([
      "Made with AI",
      "Made without AI",
      "Not known whether AI was used",
      "Not known whether AI was used",
    ]);
  });

  it("gives notice only of what is not known", () => {
    expect(rightsNotices([media("a.png")], [library()])).toEqual([]);
  });

  it("asks about AI of pictures, icons and videos alone", () => {
    const unknown = { licence: "unknown", ai_generated: null };
    const font = media("a.woff2", { category: "fonts", ...unknown });
    expect(
      rightsNotices(
        [media("a.png", unknown), media("b.png"), font],
        [library(unknown)]
      )
    ).toEqual([
      "Right of use not known for 3 of 4 items.",
      "Not known whether AI was used for 1 of 2 pictures, icons and videos.",
    ]);
    expect(rightsNotices([font], [library({ ai_generated: null })])).toEqual([
      "Right of use not known for 1 of 2 items.",
    ]);
  });
});

describe("the files", () => {
  it("keeps the team's originals apart from what the product shows", () => {
    const files = groupFiles([
      media("design/sources/hero.psd", { placement: "sources" }),
      media("public/media/images/b.png"),
      media("public/media/brand/logo.svg", { category: "brand" }),
      media("public/media/icons/x.svg", { category: "icons" }),
    ]);
    expect(files.pictures.map((m) => m.path)).toEqual([
      "public/media/brand/logo.svg",
      "public/media/images/b.png",
    ]);
    expect(files.icons).toHaveLength(1);
    expect(files.sources).toHaveLength(1);
  });

  it("says what is not listed, with the count when there is one", () => {
    expect(notListed([])).toBe(
      "Not listed: drawings that are part of the program itself."
    );
    expect(
      notListed([
        { reason: "test_fixture", files: 2 },
        { reason: "documentation", files: 1 },
      ])
    ).toBe(
      "Not listed: drawings that are part of the program itself, and 3 test or documentation pictures."
    );
  });

  it("has words for every reason the server gives", () => {
    const reasons = [
      "hash_mismatch",
      "lfs_pointer",
      "too_large",
      "symlink",
      "not_media",
      "missing",
      "unusable_hash",
    ];
    const said = reasons.map(whyNotShown);
    expect(new Set([...said, whyNotShown(null)]).size).toBe(8);
    for (const reason of reasons) expect(mayRetry(reason)).toBe(false);
    // A reason this page does not know yet is no fault of the service.
    expect(whyNotShown("something_new")).toBe("We could not read it.");
    expect(mayRetry("something_new")).toBe(true);
  });

  it("tells every refusal of a file apart, and waits for what comes later", () => {
    const refused = (code: string, reason: string | null = null) =>
      new StyleRequestError(503, code, reason, null, "raw");
    const why = (code: string, reason?: string) =>
      whyNotShown(fileReason(refused(code, reason)));
    expect(why("style_file_not_named")).toBe("The product no longer uses it.");
    expect(why("style_not_recorded", "not_compiled")).toBe(
      "No style is recorded for this product today."
    );
    expect(why("not_shared_with_you")).toBe(
      "The team has not shared this with you."
    );
    expect(why("style_product_not_found")).toBe(
      "This project has no such product."
    );
    expect(why("style_file_not_shown", "symlink")).toBe(
      "It only points to another file."
    );
    // This "too large" is about the product's record and not about the file.
    const service = "The service that holds it is not answering right now.";
    expect(why("style_could_not_read", "too_large")).toBe(service);
    expect(whyNotShown(fileReason(new TypeError("no network")))).toBe(service);

    for (const code of ["style_file_still_loading", "style_still_reading"])
      expect(isStillLoading(refused(code))).toBe(true);
    expect(isStillLoading(refused("style_could_not_read"))).toBe(false);
  });

  it("tells what nobody should use from what it cannot judge", () => {
    const say = (reason: string) => notShown("This picture", reason);
    expect(say("unsafe_svg")).toBe(
      "This file holds something that a picture should not hold. Ask the team for a clean file."
    );
    expect(say("unchecked_svg")).toBe(
      "This page could not check this file. Open it only if you trust the team that made it."
    );
    expect(say("missing")).toBe(
      "This picture could not be shown. The file is no longer there."
    );
    for (const reason of ["unsafe_svg", "unchecked_svg"])
      expect(mayRetry(reason)).toBe(false);
  });
});

describe("where a typeface's letters come from", () => {
  const regular = media("public/media/fonts/Inter-Regular.woff2", {
    type: "font",
    category: "fonts",
  });
  const italic = media("public/media/fonts/Inter-Italic.woff2", {
    type: "font",
    category: "fonts",
  });

  it("takes the upright file of the product's own", () => {
    expect(
      typefaceSource(
        typeface({ files: [italic.path, regular.path] }),
        [italic, regular],
        []
      )
    ).toEqual({ from: "file", file: regular });
  });

  it("does not claim a file the product does not list", () => {
    expect(typefaceSource(typeface({ files: ["gone.woff2"] }), [], [])).toEqual(
      { from: "nowhere" }
    );
  });

  it("has no letters of a typeface from a library, or on some devices only", () => {
    for (const other of [{ library: "next/font" }, { family: "Cascadia Code" }])
      expect(typefaceSource(typeface(other), [], [])).toEqual({
        from: "nowhere",
      });
  });

  it("takes this site's copy only of the same typeface of the same provider", () => {
    const from = (
      family: string,
      over: Parameters<typeof library>[0] = {}
    ): string =>
      typefaceSource(
        typeface({ family, library: family }),
        [],
        [
          library({
            kind: "font",
            name: family,
            family,
            provider: "google-fonts",
            ...over,
          }),
        ]
      ).from;
    for (const family of ["Geist", "Geist Mono", "Newsreader"])
      expect(from(family)).toBe("site");
    expect(from("Geist", { provider: null })).toBe("nowhere");
    expect(from("Geist", { provider: "another-host" })).toBe("nowhere");
    expect(from("Geist", { family: "Geist Sans" })).toBe("nowhere");
    expect(from("Inter", { family: "Geist" })).toBe("nowhere");
    expect(from("Inter")).toBe("nowhere");
  });

  it("knows the typefaces that this site really loads from Google Fonts", () => {
    const source = (path: string) =>
      readFileSync(resolve(process.cwd(), "src/app", path), "utf8");
    expect(source("layout.tsx")).toMatch(
      /import \{ Geist, Geist_Mono \} from "next\/font\/google"/
    );
    expect(source("(app)/overview/layout.tsx")).toMatch(
      /import \{ Newsreader \} from "next\/font\/google"/
    );
  });
});

describe("a value is drawn only when it is one by itself", () => {
  it.each([
    ["spacing", "0.75rem", true],
    ["spacing", "0", true],
    ["spacing", "calc(1px + 1vw)", false],
    ["spacing", "var(--gap)", false],
    ["spacing", "auto", false],
    ["corners", "6px", true],
    ["corners", "8px 4px / 50%", true],
    ["corners", "var(--radius)", false],
    ["corners", "calc(var(--radius) - 2px)", false],
    ["shadows", "0 1px 2px #0003", true],
    ["shadows", "0 1px 2px 0 rgb(0 0 0 / 0.05)", true],
    [
      "shadows",
      "rgba(0, 0, 0, 0.1) 0px 4px 6px -1px inset, 0 1px 2px #000",
      true,
    ],
    ["shadows", "0 1px 2px var(--shadow)", false],
    ["shadows", "0 1px 2px currentColor", false],
    ["shadows", "0 1px 2px", false],
    ["shadows", "0 1px 2px #000, 0 0 1px", false],
    ["shadows", "0 var(--y) 2px #000", false],
    ["shadows", "none", false],
    ["movement", "120ms", false],
  ] as const)("%s %s: %s", (kind, css, drawn) => {
    expect(isDrawable(kind, css)).toBe(drawn);
  });
});

describe("the rest of the look", () => {
  const leaves = [
    leaf("color.brand.blue", "#336699"),
    leaf("color.role.accent-text", "#ffffff"),
    leaf("color.role.unused", null, { state: "none" }),
    leaf("space.scale.2", "8px", { type: "dimension" }),
    leaf("space.scale.1", "4px", { type: "dimension" }),
    leaf("space.radius.card", "6px", { type: "dimension", state: "in_use" }),
    leaf("space.depth.card", "0 1px 2px #0003", { type: "shadow" }),
    leaf("motion.duration.fast", "120ms", { type: "duration" }),
  ];

  it("lists the colours that are not main ones, and none that do not exist", () => {
    expect(otherColours(DECIDED, leaves)).toEqual([
      { title: "Role", colours: [leaves[1]] },
    ]);
  });

  it("sorts spacing, corners, shadows and movement, and says what is open", () => {
    const details = designerDetails(leaves);
    expect(
      details.map((d) => [d.title, d.undecided, d.values.map((v) => v.css)])
    ).toEqual([
      ["Spacing", false, ["4px", "8px"]],
      ["Corners", true, ["6px"]],
      ["Shadows", false, ["0 1px 2px #0003"]],
      ["Movement", false, ["120ms"]],
    ]);
    expect(details[3]?.values[0]?.label).toBe("Duration fast");
    // Nothing recorded is not "decided".
    expect(designerDetails([]).every((d) => d.undecided)).toBe(true);
  });
});
