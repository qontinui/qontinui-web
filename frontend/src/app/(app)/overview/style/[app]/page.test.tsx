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
  UNDECIDED,
  app,
  colour,
  compiled,
  leaf,
  library,
  media,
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

beforeEach(() => {
  stubOnScreen();
  createObjectURL.mockClear();
  Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() });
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
      "Interface colours — shown in the colours in use today",
      "Code typeface — shown in Geist Mono for now",
    ]);
    // ... and the typeface itself carries the mark.
    expect(byId(`${P}.typefaces`)).toHaveTextContent(
      "Not decided yet — shown in Geist for now"
    );
    expect(byId(`${P}.version`)).toHaveTextContent(
      "From the newest version, 20 Dec 2026. What people see online can be older."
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
    // Token paths are a developer's words.
    expect(document.body).not.toHaveTextContent("color.role");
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

  it("is not available where the typeface comes from elsewhere", async () => {
    expect(await sampleOf({ library: "next/font" })).toHaveTextContent(
      "Sample not available — this typeface is loaded from elsewhere"
    );
  });

  it("is not shown where only the reader's device may have it", async () => {
    const shown = await sampleOf({ family: "Cascadia Code" });
    expect(shown).toHaveTextContent(
      "No sample — used only where the reader’s device has it"
    );
    expect(shown).not.toHaveTextContent("quick brown fox");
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
        "The sample could not be shown."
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
      "Free to use under the ISC License",
      "Right of use not known for 1 of 3 items.",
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
        "This picture could not be shown. The drawing holds something that a picture should not hold."
      )
    );
    expect(screen.queryByRole("img", { name: "A mark" })).toBeNull();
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
  ])("says why a file is not shown: %s", async (reason, why) => {
    await open(withMedia(media("a.png")), {
      [fileRoute("a")]: refusal(404, "style_file_not_shown", { reason }),
    });
    await waitFor(() => expect(files()).toHaveTextContent(why));
    expect(files()).toHaveTextContent("This picture could not be shown.");
    // Another try changes nothing about these.
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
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
      "We could not read this one. It is tried again by itself."
    );
  });

  it.each([
    [
      503,
      "style_could_not_read",
      "We could not read this one. It is tried again by itself.",
    ],
    [
      503,
      "style_still_reading",
      "We are still collecting this. Try again in a minute.",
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
