/**
 * One product's page: what is not decided and what stands in for it, what it
 * may show of each file and typeface, and the sentence for each thing it
 * cannot show.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@/components/overview/__fixtures__/renderInTeamView";
import { render as renderBare } from "@testing-library/react";
import { ClientViewFixture } from "@/components/overview/__fixtures__/ClientViewFixture";
import {
  DECIDED,
  LOGO_IN_USE,
  UNDECIDED,
  app,
  colour,
  compiled,
  leaf,
  library,
  media,
  part,
  product,
  sha,
  typeface,
  unrecorded,
} from "../../_lib/style-fixtures";
import {
  file,
  refusal,
  serveStyle,
  stubOnScreen,
  type Answers,
} from "../../_lib/style-server";

vi.mock("next/navigation", () => ({ useParams: () => ({ app: "atlas" }) }));

import StyleProductPage from "./page";

const P = "overview.style-product";
const byId = (id: string) =>
  document.querySelector<HTMLElement>(`[data-ui-bridge-id="${id}"]`);
const fileRoute = (digit: string) => `/style/atlas/files/${sha(digit)}`;

const createObjectURL = vi.fn(() => "blob:made");
const revokeObjectURL = vi.fn();

beforeEach(() => {
  stubOnScreen();
  createObjectURL.mockClear();
  revokeObjectURL.mockClear();
  Object.assign(URL, { createObjectURL, revokeObjectURL });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function open(answer: Answers[string], more: Answers = {}) {
  const server = serveStyle({ "/style/atlas": answer, ...more });
  render(<StyleProductPage />);
  await waitFor(() => expect(byId(`${P}.loading`)).toBeNull());
  return server;
}

describe("what a product looks like", () => {
  it("leads with every undecided part and what stands in for it", async () => {
    await open(product(app("atlas", { look: UNDECIDED })));
    const lines = within(byId(`${P}.undecided`)!)
      .getAllByRole("listitem")
      .map((li) => li.textContent);
    expect(lines).toEqual([
      "No logo decided yet — the name is shown instead",
      "Main colours — shown in the interface colours",
      "Typeface — shown in Geist for now",
      "Interface colours (buttons, links and input fields) — shown in the colours in use today",
      "Code typeface (program code) — shown in Geist Mono for now",
    ]);
    // ... and the typeface itself carries the mark.
    expect(byId(`${P}.typefaces`)).toHaveTextContent(
      "Not decided yet — shown in Geist for now"
    );
    expect(byId(`${P}.version`)).toHaveTextContent(
      "From the newest version, 20 Dec 2026. What people see online can be older."
    );
  });

  it("explains the code typeface where no line above has named it", async () => {
    await open(product(app("atlas")));
    expect(byId(`${P}.typefaces`)).toHaveTextContent(
      "Code typeface (program code)"
    );
  });

  it.each([
    ["none", [], "This product has none."],
    ["decided", ["Inter", "monospace"], "Inter and the device’s own typeface"],
    ["decided", [], "Its name is not recorded."],
  ] as const)(
    "says something below a code typeface that is %s, with %j",
    async (state, values, sentence) => {
      const look = {
        ...DECIDED,
        parts: [part("code_typeface", { state, values: [...values] })],
        typefaces: [],
      };
      await open(product(app("atlas", { look })));
      expect(byId(`${P}.typefaces`)).toHaveTextContent(
        `Code typeface (program code)${sentence}`
      );
    }
  );

  it("names what a device without the typeface shows, on the same line", async () => {
    const typefaces = [
      typeface({ family: "SF Mono", part: "code_typeface" }),
      typeface({ family: "monospace", part: "code_typeface" }),
    ];
    await open(product(app("atlas", { look: { ...DECIDED, typefaces } })));
    expect(
      screen.getByText(/^SF Mono/, { selector: "dd p" })
    ).toHaveTextContent(/^SF Mono, otherwise the device’s own typeface$/);
  });

  it("falls back to the colours of what shows the product", async () => {
    const look = {
      ...DECIDED,
      parts: [
        part("interface_colours", {
          state: "undecided",
          stands_in: "the browser's own colours where none is decided",
        }),
      ],
    };
    await open(
      product(app("atlas", { look }), compiled({ framework: "expo" }))
    );
    expect(byId(`${P}.undecided.interface_colours`)).toHaveTextContent(
      "shown in the device's own colours where none is decided"
    );
  });

  it("marks a main colour that is in use but undecided", async () => {
    const look = {
      ...DECIDED,
      main_colours: [
        colour("Blue", "#336699"),
        colour("Sun", "#ffcc00", { state: "in_use" }),
      ],
    };
    await open(product(app("atlas", { look })));
    const [blue, sun] = within(byId(`${P}.colours`)!).getAllByRole("listitem");
    expect(blue).not.toHaveTextContent("Not decided yet");
    expect(sun).toHaveTextContent("Not decided yet");
  });

  it("does not call a look decided that leaves a part out", async () => {
    await open(product(app("atlas", { look: { ...DECIDED, parts: [] } })));
    expect(byId(`${P}.decided`)).toHaveTextContent(
      "Not known whether decided: logo, main colours, typeface, interface colours, code typeface."
    );
    expect(byId(`${P}.typefaces`)).toHaveTextContent(
      "Nothing is known about this product’s typefaces."
    );
    cleanup();
    const look = { ...UNDECIDED, parts: UNDECIDED.parts.slice(0, 4) };
    await open(product(app("atlas", { look })));
    expect(byId(`${P}.undecided`)).toHaveTextContent(
      "Not known whether decided: code typeface."
    );
  });

  it("shows a colour that is this site's own as its text only", async () => {
    const look = {
      ...DECIDED,
      main_colours: [
        colour("Blue", "#336699"),
        colour("Ours", "var(--primary)"),
      ],
    };
    await open(product(app("atlas", { look })));
    const [blue, ours] = within(byId(`${P}.colours`)!).getAllByRole("listitem");
    expect(blue!.querySelector("[style]")).not.toBeNull();
    expect(ours!.querySelector("[style]")).toBeNull();
    expect(ours).toHaveTextContent("var(--primary)");
  });

  it("does not invent main colours for a product that records none", async () => {
    await open(product(app("atlas", { look: UNDECIDED })));
    expect(byId(`${P}.colours`)).toHaveTextContent(
      "No main colours are recorded for this product."
    );
  });

  it("copies a colour's exact value", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    await open(product(app("atlas")));
    fireEvent.click(screen.getByRole("button", { name: "Copy #336699" }));
    expect(await screen.findByText("Copied")).toBeInTheDocument();
    expect(writeText).toHaveBeenCalledWith("#336699");
  });

  it("keeps the other colours and the designer's numbers closed", async () => {
    await open(
      product(
        app("atlas"),
        compiled({
          leaves: [
            leaf("color.role.accent", "#aa0000"),
            leaf("space.scale.1", "4px", { type: "dimension" }),
          ],
        })
      )
    );
    for (const id of [`${P}.other-colours`, `${P}.designers`])
      expect(byId(id)).not.toHaveAttribute("open");
    expect(byId(`${P}.other-colours`)).toHaveTextContent(
      "All other colours (1)"
    );
    // The length itself can be drawn; what it says of this site could not.
    expect(byId(`${P}.designers`)!.querySelector("[style]")).toHaveStyle({
      width: "4px",
    });
    // Token paths are a developer's words.
    expect(document.body).not.toHaveTextContent("color.role");
  });

  it("draws no shadow or corner that takes something of this site", async () => {
    await open(
      product(
        app("atlas"),
        compiled({
          leaves: [
            leaf("space.radius.card", "var(--radius)", { type: "dimension" }),
            leaf("space.depth.card", "0 1px 2px var(--ring)", {
              type: "shadow",
            }),
          ],
        })
      )
    );
    const designers = byId(`${P}.designers`)!;
    expect(designers).toHaveTextContent("0 1px 2px var(--ring)");
    expect(designers.querySelector("[style]")).toBeNull();
  });

  it("counts the colours that have no value yet, and draws none for them", async () => {
    await open(
      product(
        app("atlas"),
        compiled({
          leaves: [
            leaf("color.role.accent", "#aa0000"),
            leaf("color.role.ring", null, { state: "undecided" }),
            leaf("color.role.input", null, { state: "undecided" }),
          ],
        })
      )
    );
    const others = byId(`${P}.other-colours`)!;
    expect(within(others).getAllByRole("listitem")).toHaveLength(1);
    expect(others).toHaveTextContent("2 more are not decided yet");
  });
});

describe("a typeface's sample", () => {
  const sampleOf = async (over: Parameters<typeof typeface>[0], more = {}) => {
    await open(
      product(
        app("atlas", { look: { ...DECIDED, typefaces: [typeface(over)] } }),
        compiled(more)
      )
    );
    return byId(`${P}.typefaces`)!;
  };

  it.each([{ library: "next/font" }, { family: "Cascadia Code" }])(
    "is not there when the page has no such letters: %j",
    async (over) => {
      const shown = await sampleOf(over);
      expect(shown).toHaveTextContent("We cannot show a sample here.");
      expect(shown).not.toHaveTextContent("quick brown fox");
    }
  );

  describe("in this site's own copy", () => {
    const hosted = (over: Parameters<typeof library>[0] = {}) => ({
      libraries: [
        library({
          kind: "font",
          name: "Geist",
          family: "Geist",
          provider: "google-fonts",
          ...over,
        }),
      ],
    });
    /** What the page's own style sheets hold, and whether it loads. */
    const fonts = (
      load: () => Promise<{ family: string; status: string }[]>
    ) => {
      const asked = vi.fn(load);
      Object.defineProperty(document, "fonts", {
        configurable: true,
        value: { load: asked, add: vi.fn(), delete: vi.fn() },
      });
      return asked;
    };
    const loaded = (family: string) => async () => [
      { family, status: "loaded" },
    ];
    afterEach(() => Reflect.deleteProperty(document, "fonts"));

    it("is shown once exactly this typeface has loaded", async () => {
      const asked = fonts(loaded('"Geist"'));
      await sampleOf({ family: "Geist", library: "Geist" }, hosted());
      const line = await screen.findByText(/quick brown fox/);
      // No second name, which another typeface could answer.
      expect(line.style.fontFamily.replace(/"/g, "")).toBe("Geist");
      expect(asked).toHaveBeenCalledWith(
        '20px "Geist"',
        expect.stringContaining("quick brown fox")
      );
    });

    it.each([
      ["the record does not name the provider", hosted({ provider: null })],
      ["it has another name", hosted({ family: "Geist Sans" })],
    ])("is not shown where %s", async (_when, more) => {
      const asked = fonts(loaded("Geist"));
      const shown = await sampleOf(
        { family: more.libraries[0]!.family, library: "Geist" },
        more
      );
      expect(shown).toHaveTextContent("We cannot show a sample here.");
      expect(asked).not.toHaveBeenCalled();
    });

    it.each([
      ["does not load", () => Promise.reject(new Error("network"))],
      ["is not on this page", async () => []],
      [
        "is still on its way",
        async () => [{ family: "Geist", status: "loading" }],
      ],
      ["is another one", loaded("Arial")],
    ])("is not shown where the typeface %s", async (_when, load) => {
      fonts(load);
      const shown = await sampleOf(
        { family: "Geist", library: "Geist" },
        hosted()
      );
      await waitFor(() =>
        expect(shown).toHaveTextContent("We cannot show a sample here.")
      );
      expect(shown).not.toHaveTextContent("quick brown fox");
    });
  });

  describe("from the product's own file", () => {
    const font = media("Signs-Regular.woff2", {
      category: "fonts",
      type: "font",
      content_type: "font/woff2",
      sha256: sha("f"),
    });
    const added: string[] = [];
    /** A typeface that has only `letters`: a browser takes every other sign from
     *  the name behind it, so that one's width changes with that name. */
    const openWith = (letters: string) => {
      vi.stubGlobal(
        "FontFace",
        class {
          constructor(readonly family: string) {}
          load() {
            return Promise.resolve(this);
          }
        }
      );
      Object.defineProperty(document, "fonts", {
        configurable: true,
        value: {
          add: (face: { family: string }) => added.push(face.family),
          delete: vi.fn(),
        },
      });
      const context = {
        font: "",
        measureText: (sign: string) => ({
          width:
            letters.includes(sign) || !context.font.includes("monospace")
              ? 10
              : 20,
        }),
      };
      vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
        context as unknown as null
      );
      return open(
        product(
          app("atlas", {
            look: { ...DECIDED, typefaces: [typeface({ files: [font.path] })] },
          }),
          compiled({ media: [font] })
        ),
        { [fileRoute("f")]: file("a font", "font/woff2") }
      );
    };
    afterEach(() => {
      cleanup(); // while the page still has its typefaces
      vi.restoreAllMocks();
      Reflect.deleteProperty(document, "fonts");
      added.length = 0;
    });

    it("shows the letters it has and takes none from another", async () => {
      await openWith("The quick brown fox");
      const [line] = await screen.findAllByText(/quick brown fox/);
      expect(line).toHaveTextContent(/^The quick brown fox u oer he o$/);
      // Only the name that file was loaded under.
      expect(line!.style.fontFamily.replace(/"/g, "")).toBe(added[0]);
      expect(added[0]).toMatch(/^style-sample-f+$/);
    });

    it("says of a typeface of icons that it has no letters", async () => {
      await openWith("");
      await waitFor(() =>
        expect(byId(`${P}.typefaces`)).toHaveTextContent(
          "The sample could not be shown. It has no letters for this line."
        )
      );
      expect(byId(`${P}.typefaces`)).not.toHaveTextContent("kind of file");
    });
  });

  it("never falls back to another typeface when the file is refused", async () => {
    vi.stubGlobal(
      "FontFace",
      class {
        load() {
          return Promise.reject(new SyntaxError("bad font"));
        }
      }
    );
    const font = media("Inter-Regular.woff2", {
      category: "fonts",
      type: "font",
      content_type: "font/woff2",
      sha256: sha("f"),
    });
    serveStyle({
      "/style/atlas": product(
        app("atlas", {
          look: { ...DECIDED, typefaces: [typeface({ files: [font.path] })] },
        }),
        compiled({ media: [font] })
      ),
      [fileRoute("f")]: file("no font", "font/woff2"),
    });
    render(<StyleProductPage />);
    await waitFor(() =>
      expect(byId(`${P}.typefaces`)).toHaveTextContent(
        "The sample could not be shown. It is not the kind of file its name says."
      )
    );
    expect(document.body).not.toHaveTextContent("quick brown fox");
  });
});

describe("the files", () => {
  const withMedia = (...files: ReturnType<typeof media>[]) =>
    product(app("atlas"), compiled({ media: files }));
  const files = () => byId(`${P}.files`)!;

  it("says for each what it is for, the right to use it, and AI", async () => {
    await open(
      product(
        app("atlas"),
        compiled({
          media: [
            media("a.png", {
              title: "Hero",
              used_for: "The first page",
              licence: "commercial",
              licence_note: "bought in 2026",
              ai_generated: true,
            }),
            media("b.png", { licence: "unknown", ai_generated: null }),
          ],
          libraries: [library()],
          excluded: [{ reason: "documentation", files: 3 }],
        })
      ),
      { [fileRoute("a")]: file("x", "image/png") }
    );
    const text = files();
    for (const sentence of [
      "The first page",
      "Licensed: bought in 2026 · Made with AI",
      "Right of use not known · Not known whether AI was used",
      "Icons from lucide",
      "Free to use, with conditions (ISC License) · Made without AI",
      "Right of use not known for 1 of 3 items.",
      "Not known whether AI was used for 1 of 2 pictures, icons and videos.",
      "Not listed: drawings that are part of the program itself, and 3 test or documentation pictures.",
    ])
      expect(text).toHaveTextContent(sentence);
  });

  it("gives no notice when everything is known", async () => {
    await open(withMedia(media("a.png")), {
      [fileRoute("a")]: file("x", "image/png"),
    });
    expect(byId(`${P}.files.notices`)).toBeNull();
  });

  it("does not read an unrecorded list as 'uses nothing'", async () => {
    await open(product(app("atlas"), compiled({ media_recorded: false })));
    expect(files()).toHaveTextContent(
      "No list of files recorded yet. The team adds it."
    );
    expect(files()).not.toHaveTextContent("of its own");
  });

  it("shows a raster picture from an object address", async () => {
    await open(withMedia(media("a.png", { alt: "A boat" })), {
      [fileRoute("a")]: file("x", "image/png"),
    });
    expect(await screen.findByRole("img", { name: "A boat" })).toHaveAttribute(
      "src",
      "blob:made"
    );
    // The address holds the bytes until it is given back.
    expect(revokeObjectURL).not.toHaveBeenCalled();
    cleanup();
    expect(revokeObjectURL.mock.calls).toEqual([["blob:made"]]);
  });

  it.each([
    ["a light mark on a dark ground", 255, "bg-black"],
    ["a dark mark on a light ground", 0, "bg-white"],
  ])("shows %s", async (_what, light, ground) => {
    // Half of the picture is see-through.
    const data = Array.from({ length: 24 * 24 }, (_, i) =>
      i % 2 ? [light, light, light, 255] : [0, 0, 0, 0]
    ).flat();
    const context = vi
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockReturnValue({
        drawImage: vi.fn(),
        getImageData: () => ({ data: new Uint8ClampedArray(data) }),
      } as unknown as null);
    await open(withMedia(media("a.png", { alt: "A boat" })), {
      [fileRoute("a")]: file("x", "image/png"),
    });
    const image = await screen.findByRole("img", { name: "A boat" });
    fireEvent.load(image);
    expect(image.parentElement).toHaveClass(ground);
    context.mockRestore();
  });

  it("does not show a drawing of a hundred thousand shapes, or blame it", async () => {
    const ten = (id: number) =>
      `<s:g id="p${id + 1}">${`<s:use href="#p${id}"/>`.repeat(10)}</s:g>`;
    const mask = (id: number) =>
      `<mask id="p${id + 1}">${`<rect mask="url(#p${id})"/>`.repeat(10)}</mask>`;
    const attack = `<s:svg xmlns:s="http://www.w3.org/2000/svg"><s:circle id="p0" r="1"/>${[0, 1, 2, 3, 4].map(ten).join("")}<s:use href="#p5"/></s:svg>`;
    const masks = `<svg xmlns="http://www.w3.org/2000/svg">${[0, 1, 2, 3, 4].map(mask).join("")}<rect mask="url(#p5)"/></svg>`;
    await open(
      withMedia(
        media("a.svg", { alt: "A mark" }),
        media("b.svg", { alt: "A mark", sha256: sha("b") })
      ),
      {
        [fileRoute("a")]: file(attack, "image/svg+xml"),
        [fileRoute("b")]: file(masks, "image/svg+xml"),
      }
    );
    await waitFor(() =>
      expect(
        within(files()).getAllByText(
          "This page could not check this file. Open it only if you trust the team that made it."
        )
      ).toHaveLength(2)
    );
    expect(screen.queryByRole("img", { name: "A mark" })).toBeNull();
  });

  it("shows a checked SVG from a data address only, never an object one", async () => {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 4"><path d="M0 0h4v4z" fill="red"/></svg>';
    await open(
      withMedia(
        media("a.svg", { alt: "A mark", content_type: "image/svg+xml" })
      ),
      {
        [fileRoute("a")]: file(svg, "image/svg+xml"),
      }
    );
    const image = await screen.findByRole("img", { name: "A mark" });
    expect(image.getAttribute("src")).toBe(
      `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
    );
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it("does not show an SVG with a script in it, whatever the record calls it", async () => {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>';
    await open(withMedia(media("a.png", { alt: "A mark" })), {
      [fileRoute("a")]: file(svg, "image/svg+xml"),
    });
    await waitFor(() =>
      expect(files()).toHaveTextContent(
        "This file holds something that a picture should not hold. Ask the team for a clean file."
      )
    );
    expect(screen.queryByRole("img", { name: "A mark" })).toBeNull();
    expect(files()).not.toHaveTextContent("could not be shown");
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it("does not draw a file whose bytes are no picture", async () => {
    await open(withMedia(media("a.png", { alt: "A mark" })), {
      [fileRoute("a")]: file("<html></html>", "text/html"),
    });
    await waitFor(() =>
      expect(files()).toHaveTextContent("This picture could not be shown.")
    );
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it.each([
    ["hash_mismatch", "The file is not the one that was recorded."],
    ["lfs_pointer", "kept somewhere this page cannot read."],
    ["unusable_hash", "The product’s own list does not say which file it is."],
  ])("says why a file is not shown: %s", async (reason, why) => {
    await open(withMedia(media("a.png")), {
      [fileRoute("a")]: refusal(404, "style_file_not_shown", { reason }),
    });
    await waitFor(() => expect(files()).toHaveTextContent(why));
    expect(files()).toHaveTextContent("This picture could not be shown.");
    // Another try changes nothing about these.
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it.each([
    [404, "style_file_not_named", "The product no longer uses it."],
    [404, "style_not_recorded", "No style is recorded for this product today."],
    [403, "not_shared_with_you", "The team has not shared this with you."],
  ])("says of a file refused with %i %s why", async (status, code, why) => {
    await open(withMedia(media("a.png")), {
      [fileRoute("a")]: refusal(status, code),
    });
    await waitFor(() =>
      expect(files()).toHaveTextContent(
        `This picture could not be shown. ${why}`
      )
    );
    expect(files()).not.toHaveTextContent("not answering");
  });

  it("waits for a file the server still collects, and then shows it", async () => {
    await open(withMedia(media("a.png", { alt: "A boat" })), {
      [fileRoute("a")]: [
        refusal(503, "style_file_still_loading", { retry_after_seconds: 0.3 }),
        file("x", "image/png"),
      ],
    });
    await waitFor(() =>
      expect(files()).toHaveTextContent("This picture is still loading.")
    );
    expect(
      await screen.findByRole("img", { name: "A boat" }, { timeout: 3000 })
    ).toBeInTheDocument();
  });

  // A small picture's box has no room for a sentence: it stands beside it.
  it("says beside an icon that it is late, and then why it is not shown", async () => {
    const icon = media("a.png", { category: "icons" });
    await open(withMedia(icon), {
      [fileRoute("a")]: [
        refusal(503, "style_file_still_loading", { retry_after_seconds: 0.3 }),
        refusal(503, "style_could_not_read", { reason: "coord_unreachable" }),
        file("x", "image/png"),
      ],
    });
    await waitFor(() =>
      expect(
        screen.getByText("This picture is still loading.").closest(".sr-only")
      ).toBeNull()
    );
    const again = await screen.findByRole(
      "button",
      { name: "Try again" },
      { timeout: 3000 }
    );
    expect(again.closest("p")).toHaveTextContent(
      "This picture could not be shown."
    );
    expect(again.closest(".sr-only")).toBeNull();
    fireEvent.click(again);
    await waitFor(() =>
      expect(files()).not.toHaveTextContent("This picture could not be shown.")
    );
  });

  it("offers another try where that can help", async () => {
    await open(withMedia(media("a.png", { alt: "A boat" })), {
      [fileRoute("a")]: [
        refusal(503, "style_could_not_read", { reason: "coord_unreachable" }),
        file("x", "image/png"),
      ],
    });
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(
      await screen.findByRole("img", { name: "A boat" })
    ).toBeInTheDocument();
  });

  it("loads a video on a click, not before", async () => {
    const clip = media("clip.mp4", {
      category: "video",
      type: "video",
      content_type: "video/mp4",
      sha256: sha("d"),
    });
    const { asked } = await open(withMedia(clip), {
      [fileRoute("d")]: file("x", "video/mp4"),
    });
    expect(asked).not.toContain(fileRoute("d"));
    fireEvent.click(screen.getByRole("button", { name: "Play clip.mp4" }));
    expect(await screen.findByLabelText("clip.mp4")).toHaveAttribute(
      "src",
      "blob:made"
    );
    expect(asked).toContain(fileRoute("d"));
    expect(revokeObjectURL).not.toHaveBeenCalled();
    cleanup();
    expect(revokeObjectURL.mock.calls).toEqual([["blob:made"]]);
  });

  it("says of a video why it does not play", async () => {
    const clip = media("clip.mp4", {
      category: "video",
      type: "video",
      content_type: "video/mp4",
    });
    await open(withMedia(clip), { [fileRoute("a")]: file("x", "video/mp4") });
    fireEvent.click(screen.getByRole("button", { name: "Play clip.mp4" }));
    fireEvent.error(await screen.findByLabelText("clip.mp4"));
    expect(files()).toHaveTextContent(
      "This video could not be shown. This browser cannot play it."
    );
    expect(screen.queryByLabelText("clip.mp4")).toBeNull();
    cleanup();

    createObjectURL.mockClear();
    await open(withMedia(clip), {
      [fileRoute("a")]: file("<html></html>", "text/html"),
    });
    fireEvent.click(screen.getByRole("button", { name: "Play clip.mp4" }));
    await waitFor(() =>
      expect(files()).toHaveTextContent(
        "This video could not be shown. It is not the kind of file its name says."
      )
    );
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it("lists the team's originals for the team alone, and apart", async () => {
    const original = media("design/sources/hero.png", {
      title: "Hero original",
      placement: "sources",
      licence: "unknown",
    });
    const answer = withMedia(original);
    await open(answer, { [fileRoute("a")]: file("x", "image/png") });
    expect(byId(`${P}.sources`)).toHaveTextContent("Hero original");
    expect(byId(`${P}.sources`)).not.toHaveAttribute("open");
    // They are not what the product uses, so they raise no notice about it.
    expect(byId(`${P}.files.notices`)).toBeNull();
    cleanup();
    serveStyle({ "/style/atlas": answer });
    renderBare(
      <ClientViewFixture tenant="00000000-0000-4000-8000-00000000000b">
        <StyleProductPage />
      </ClientViewFixture>
    );
    await screen.findByRole("heading", { name: "Atlas" });
    expect(document.body).not.toHaveTextContent("Hero original");
  });
});

describe("the logo", () => {
  const logo = {
    path: "public/media/brand/logo.svg",
    sha256: sha("e"),
    bytes: 2048,
    content_type: "image/svg+xml",
    alt: "A blue wave",
  };

  it("can be downloaded as a plain file, with its type and size", async () => {
    let saved: string | undefined;
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(function (this: HTMLAnchorElement) {
        saved = this.download;
      });
    await open(product(app("atlas", { logo })), {
      [fileRoute("e")]: file(
        '<svg xmlns="http://www.w3.org/2000/svg"/>',
        "image/svg+xml"
      ),
    });
    const [button] = screen.getAllByRole("button", {
      name: /Download the logo \(SVG, 2(\.0)? KB\)/,
    });
    fireEvent.click(button!);
    await waitFor(() => expect(saved).toBe("Atlas logo.svg"));
    // An object address of an SVG runs as this site when it is opened.
    const made = createObjectURL.mock.calls as unknown as [Blob][];
    expect(made.map(([blob]) => blob.type)).toEqual([
      "application/octet-stream",
    ]);
    click.mockRestore();
  });

  it.each([
    ["decided", DECIDED],
    ["undecided", UNDECIDED],
  ])(
    "says the right to use it at every button, with a look that is %s",
    async (_look, look) => {
      const unclear = media(logo.path, {
        sha256: logo.sha256,
        licence: "unknown",
      });
      await open(
        product(app("atlas", { logo, look }), compiled({ media: [unclear] }))
      );
      const buttons = screen.getAllByRole("button", {
        name: /Download the logo/,
      });
      // One for a wide screen and one for a narrow one.
      expect(buttons).toHaveLength(2);
      for (const button of buttons)
        expect(button).toHaveAccessibleDescription("Right of use not known");
      // On a narrow screen the button is far below the logo.
      expect(
        byId(`${P}.logo.right-narrow`)!.parentElement!.parentElement
      ).toContainElement(screen.getByRole("heading", { level: 2 }));
      expect(byId(`${P}.logo.right-narrow`)).toHaveTextContent(
        look === DECIDED
          ? /^Logo: Right of use not known$/
          : /^Logo not decided yet · Right of use not known$/
      );
    }
  );

  const drawing = (inner: string) =>
    file(
      `<svg xmlns="http://www.w3.org/2000/svg">${inner}</svg>`,
      "image/svg+xml"
    );
  const UNSAFE =
    "This file holds something that a picture should not hold. Ask the team for a clean file.";
  const UNCHECKED =
    "This page could not check this file. Open it only if you trust the team that made it.";

  it("is no download when it holds something else", async () => {
    await open(product(app("atlas", { logo })), {
      [fileRoute("e")]: drawing("<script>alert(1)</script>"),
    });
    expect(await screen.findByText(UNSAFE)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Download/ })).toBeNull();
    // Its right of use is still said, for a wide screen and for a narrow one.
    expect(screen.getAllByText(/^Logo: Right of use not known$/)).toHaveLength(
      2
    );
  });

  it.each([
    ["<script>alert(1)</script>", UNSAFE, 0],
    ['<filter id="f"/>', UNCHECKED, 1],
  ])(
    "is looked at on its way out when the page has not shown it: %s",
    async (inner, sentence, handedOut) => {
      vi.stubGlobal(
        "IntersectionObserver",
        class {
          observe() {}
          disconnect() {}
          unobserve() {}
        }
      );
      await open(product(app("atlas", { logo })), {
        [fileRoute("e")]: drawing(inner),
      });
      const [button] = screen.getAllByRole("button", { name: /Download/ });
      fireEvent.click(button!);
      expect(await screen.findByRole("alert")).toHaveTextContent(sentence);
      expect(createObjectURL).toHaveBeenCalledTimes(handedOut);
    }
  );

  it("is still a download when the page cannot check it, with that said", async () => {
    // A script that the check does not find, and the browser does.
    const hidden = `<!DOCTYPE svg [<!ENTITY x "&#60;script&#62;1&#60;/script&#62;">]><svg xmlns="http://www.w3.org/2000/svg">&x;</svg>`;
    await open(product(app("atlas", { logo })), {
      [fileRoute("e")]: file(hidden, "image/svg+xml"),
    });
    // At the logo, and on a narrow screen at the download far below it.
    await waitFor(() => expect(screen.getAllByText(UNCHECKED)).toHaveLength(2));
    const buttons = screen.getAllByRole("button", { name: /Download/ });
    expect(buttons).toHaveLength(2);
    fireEvent.click(buttons[0]!);
    await waitFor(() => expect(createObjectURL).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(buttons[0]).toBeEnabled());
    expect(screen.getAllByText(UNCHECKED)).toHaveLength(2);
  });

  it.each([
    [
      refusal(404, "style_file_not_named"),
      "The logo could not be downloaded. The product no longer uses it.",
    ],
    [
      refusal(403, "not_shared_with_you"),
      "The logo could not be downloaded. The team has not shared this with you.",
    ],
    [
      refusal(503, "style_could_not_read", { reason: "coord_unreachable" }),
      "The logo could not be downloaded. The service that holds it is not answering right now.",
    ],
    [
      refusal(503, "style_still_reading", { retry_after_seconds: 60 }),
      "The file is still loading. Try again in a moment.",
    ],
  ])("says why it could not be downloaded", async (answer, sentence) => {
    await open(product(app("atlas", { logo })), { [fileRoute("e")]: answer });
    const [button] = screen.getAllByRole("button", {
      name: /Download the logo/,
    });
    fireEvent.click(button!);
    expect(await screen.findByRole("alert")).toHaveTextContent(sentence);
  });

  it("is shown and offered though nobody has decided on it", async () => {
    await open(product(app("atlas", { logo, look: LOGO_IN_USE })), {
      [fileRoute("e")]: file(
        '<svg xmlns="http://www.w3.org/2000/svg"/>',
        "image/svg+xml"
      ),
    });
    expect(
      await screen.findByRole("img", { name: "A blue wave" })
    ).toBeInTheDocument();
    expect(screen.getByText("Logo not decided yet")).toBeInTheDocument();
    expect(byId(`${P}.undecided`)).toHaveTextContent(
      "Not decided yetLogo — one is in use for now"
    );
    expect(document.body).not.toHaveTextContent(/No logo|name is shown/);
    expect(
      screen.getAllByRole("button", {
        name: /^Download the logo in use for now \(SVG/,
      })
    ).toHaveLength(2);
    cleanup();
    await open(product(app("atlas", { logo })));
    expect(screen.queryByText("Logo not decided yet")).toBeNull();
  });

  it("gives each thing on the page an id of its own", async () => {
    await open(product(app("atlas", { logo, look: UNDECIDED })));
    const ids = [
      ...document.querySelectorAll<HTMLElement>("[data-ui-bridge-id]"),
    ].map((element) => element.dataset.uiBridgeId);
    expect(ids).toContain(`${P}.logo.download`);
    expect(ids).toEqual([...new Set(ids)]);
  });
});

describe("a product that cannot be shown", () => {
  it("names a product without a recorded style, and says who adds it", async () => {
    await open(product(unrecorded("atlas"), null));
    expect(screen.getByRole("heading", { name: "Atlas" })).toBeInTheDocument();
    expect(byId(`${P}.state`)).toHaveTextContent(
      "No style recorded yet. The team adds it."
    );
  });

  it("gives a customer no repository's name for a product's", async () => {
    const answer = product(unrecorded("atlas"), null);
    await open(answer);
    expect(document.body).toHaveTextContent("Named after its repository");
    cleanup();
    serveStyle({ "/style/atlas": answer });
    renderBare(
      <ClientViewFixture tenant="00000000-0000-4000-8000-00000000000b">
        <StyleProductPage />
      </ClientViewFixture>
    );
    expect(
      await screen.findByRole("heading", {
        name: "A product without a name yet",
      })
    ).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent("Atlas");
  });

  it("does not call an unreadable one unrecorded", async () => {
    await open(
      product(app("atlas", { state: "unreadable", look: null }), null)
    );
    expect(byId(`${P}.state`)).toHaveTextContent(
      "We could not read this one. The page tries again by itself."
    );
  });

  it.each([
    [
      503,
      "style_could_not_read",
      "We could not read this one. The page tries again by itself.",
    ],
    [
      503,
      "style_still_reading",
      "We are still collecting this. The page tries again by itself.",
    ],
    [403, "not_shared_with_you", "The team has not shared this with you."],
    [404, "style_product_not_found", "This project has no such product."],
  ])("answers %i %s in its own words", async (status, code, sentence) => {
    await open(refusal(status, code));
    expect(byId(`${P}.error`)).toHaveTextContent(sentence);
    expect(document.body).not.toHaveTextContent(/no style recorded/i);
  });

  it("leads back to the list", async () => {
    await open(product(app("atlas")));
    expect(screen.getByRole("link", { name: "All products" })).toHaveAttribute(
      "href",
      "/overview/style"
    );
  });
});
