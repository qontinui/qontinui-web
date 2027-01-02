import { describe, expect, it } from "vitest";
import {
  designerDetails,
  groupFiles,
  inListOrder,
  listSummary,
  notListed,
  otherColours,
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
  unreadSentences,
  useOfAi,
  versionOf,
  versionSentence,
  whyNotShown,
} from "./style";
import { StyleRequestError } from "./style-api";
import {
  AS_OF,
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

const asOf = new Date(AS_OF);

describe("what is not decided", () => {
  it("names what stands in for each part, in the plan's words", () => {
    expect(UNDECIDED.parts.map(undecidedSentence)).toEqual([
      "No logo decided yet — the name is shown instead",
      "Main colours — shown in the interface colours",
      "Typeface — shown in Geist for now",
      "Interface colours — shown in the colours in use today",
      "Code typeface — shown in Geist Mono for now",
    ]);
  });

  it("says a value that is in use but undecided is not decided", () => {
    const used = part("logo", { state: "in_use", values: ["logo.png"] });
    expect(undecidedSentence(used)).toBe("Logo — one is in use for now");
    expect(undecidedSummary({ ...DECIDED, parts: [used] })).toBe(
      "Not decided: logo"
    );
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

  it("counts undecided, not recorded and not readable apart", () => {
    expect(listSummary(apps)).toBe(
      "2 of 5 products have undecided parts. 1 has no recorded style. 1 could not be read."
    );
    expect(listSummary([app("atlas", { look: UNDECIDED })])).toBe(
      "1 of 1 product has undecided parts."
    );
  });

  it("says all is decided only of the products whose look it knows", () => {
    expect(listSummary([app("atlas"), app("boat")])).toBe(
      "Every part of the look is decided in every product."
    );
    expect(listSummary([app("atlas"), unrecorded("mill")])).toBe(
      "Every part of the look is decided in 1 of 2 products. 1 has no recorded style."
    );
    expect(listSummary([unrecorded("mill")])).toBe("1 has no recorded style.");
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

  it("says what is still being collected and what could not be read", () => {
    expect(
      unreadSentences([
        { repo: "example/a", state: "reading" },
        { repo: "example/b", state: "reading" },
        { repo: "example/well", state: "unreadable" },
        { repo: "example/mirror", state: "no_mirror" },
      ])
    ).toEqual([
      "We are still collecting 2 more. Try again in a minute.",
      "We could not read 2 more: mirror and well. They are tried again by themselves.",
    ]);
    expect(unreadSentences([])).toEqual([]);
  });
});

describe("how new it is", () => {
  const of = (state: string, ago: number | null) =>
    app("atlas", { mirror: { state, fetched_seconds_ago: ago } });

  it("gives the newest version its own date", () => {
    expect(versionSentence(of("current", 60), asOf)).toBe(
      "From the newest version, 20 Dec 2026. What people see online can be older."
    );
  });

  it("says when it was last read wherever it may have changed since", () => {
    // Read three days ago.
    expect(versionSentence(of("not_fresh", 3 * 86_400), asOf)).toBe(
      "Last read 30 Dec 2026; it may have changed since. What people see online can be older."
    );
    // The branch has moved on: the version's own date is what is known.
    expect(versionOf(of("behind", 60), asOf)).toEqual({
      newest: false,
      date: "20 Dec 2026",
    });
    // A state this page does not know is not "the newest" either.
    expect(versionOf(of("something_new", null), asOf).newest).toBe(false);
    expect(
      versionSentence({ mirror: { state: "absent" }, commit_time: null }, asOf)
    ).toContain("It may have changed since it was last read.");
  });
});

describe("one sentence for each state", () => {
  const refusal = (status: number, code: string) =>
    new StyleRequestError(status, code, null, null, "raw");

  it("never says 'not recorded' of something it could not read", () => {
    const missing = stateSentence({ state: "not_recorded" });
    expect(missing).toBe("No style recorded yet. The team adds it.");
    for (const state of ["unreadable", "no_mirror"] as const)
      expect(stateSentence({ state })).toBe(
        "We could not read this one. It is tried again by itself."
      );
    for (const of of ["list", "product"] as const)
      expect(
        refusalSentence(refusal(503, "style_could_not_read"), of)
      ).not.toBe(missing);
  });

  it("has a sentence for each refusal", () => {
    expect(refusalSentence(refusal(503, "style_could_not_read"), "list")).toBe(
      "We could not read the styles. This is tried again by itself."
    );
    expect(
      refusalSentence(refusal(503, "style_still_reading"), "product")
    ).toBe("We are still collecting this. Try again in a minute.");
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
    expect(of("own")).toBe("Made by us");
    expect(of("ISC")).toBe("Free to use under the ISC License");
    expect(of("Zlib")).toBe("Free to use under Zlib");
    expect(of("commercial", "bought in 2026")).toBe("Licensed: bought in 2026");
    expect(of("unknown")).toBe("Right of use not known");
  });

  it("does not call a licence that forbids business use free", () => {
    expect(of("CC-BY-NC-4.0")).toBe("Licensed: CC-BY-NC-4.0");
    expect(of("LicenseRef-vendor", "no resale")).toBe("Licensed: no resale");
  });

  it("tells made, not made and not known apart", () => {
    expect([true, false, null, undefined].map(useOfAi)).toEqual([
      "Made with AI",
      null,
      "Not known whether AI was used",
      "Not known whether AI was used",
    ]);
  });

  it("gives notice only of what is not known", () => {
    expect(rightsNotices([media("a.png"), library()])).toEqual([]);
    expect(
      rightsNotices([
        media("a.png", { licence: "unknown", ai_generated: null }),
        media("b.png", { ai_generated: null }),
      ])
    ).toEqual([
      "Right of use not known for 1 of 2 items.",
      "Not known whether AI was used for 2 of 2 items.",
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
    const other = whyNotShown(null);
    for (const reason of [
      "hash_mismatch",
      "lfs_pointer",
      "too_large",
      "symlink",
      "not_media",
      "missing",
    ])
      expect(whyNotShown(reason)).not.toBe(other);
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
      typefaceSource(typeface({ files: [italic.path, regular.path] }), [
        italic,
        regular,
      ])
    ).toEqual({ from: "file", file: regular });
  });

  it("does not claim a file the product does not list", () => {
    expect(typefaceSource(typeface({ files: ["gone.woff2"] }), [])).toEqual({
      from: "elsewhere",
    });
  });

  it("tells a library's typeface from the device's", () => {
    expect(typefaceSource(typeface({ library: "next/font" }), [])).toEqual({
      from: "elsewhere",
    });
    // No file and no library: shown only where the device has it.
    expect(typefaceSource(typeface({ family: "Cascadia Code" }), [])).toEqual({
      from: "device",
    });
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
