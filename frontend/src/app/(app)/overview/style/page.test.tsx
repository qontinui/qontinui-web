/**
 * The Style page's list: one test for each state a reader can meet, each with
 * the sentence the plan gives it. The requests are real ones, answered at
 * `window.fetch`.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@/components/overview/__fixtures__/renderInTeamView";
import { plainLanguageViolations } from "../_lib/plain-language";
import {
  UNDECIDED,
  app,
  product,
  sha,
  styles,
  unrecorded,
} from "../_lib/style-fixtures";
import {
  file,
  refusal,
  serveStyle,
  stubOnScreen,
  type Answers,
} from "../_lib/style-server";
import StylePage from "./page";

const byId = (id: string) =>
  document.querySelector<HTMLElement>(`[data-ui-bridge-id="${id}"]`);

beforeEach(stubOnScreen);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function open(list: Answers[string], more: Answers = {}) {
  const server = serveStyle({ "/style": list, ...more });
  const view = render(<StylePage />);
  await waitFor(() => expect(byId("overview.style.loading")).toBeNull());
  return { ...server, ...view };
}

describe("the list of products", () => {
  it("shows each look, and what nobody has decided, by name", async () => {
    await open(
      styles([
        app("atlas"),
        app("boat", { look: UNDECIDED }),
        unrecorded("mill"),
      ])
    );
    expect(byId("overview.style.summary")).toHaveTextContent(
      "1 of 3 products has undecided parts. 1 has no recorded style."
    );
    expect(document.body).toHaveTextContent(
      "From the newest version. What people see online can be older."
    );
    const rows = within(screen.getByRole("list", { name: "Products" }))
      .getAllByRole("listitem")
      .map((row) => row.textContent);
    expect(rows[0]).toContain("Boat");
    expect(rows[0]).toContain(
      "Not decided: logo, main colours, typeface, interface colours, code typeface"
    );
    expect(rows[1]).toContain("Mill");
    expect(rows[1]).toContain("No style recorded yet. The team adds it.");
    expect(rows[2]).toContain("Atlas");
    expect(rows[2]).toContain("Every part of the look is decided");
    expect(rows[2]).toContain("Inter");
    expect(rows[2]).toContain("20 Dec 2026");
    expect(
      screen.getByRole("img", { name: "Main colours: Blue, Sun" })
    ).toBeInTheDocument();
    expect(plainLanguageViolations(document.body)).toEqual([]);
  });

  it("opens a product inside the view it is in", async () => {
    await open(styles([app("atlas"), app("boat")]));
    expect(screen.getByRole("link", { name: "Atlas" })).toHaveAttribute(
      "href",
      "/overview/style/atlas"
    );
  });

  it("keeps 'could not read' and 'not recorded' apart, row by row", async () => {
    await open(
      styles([
        app("lamp", { state: "unreadable", look: null, reason: "bad" }),
        app("mast", { state: "no_mirror", look: null }),
        unrecorded("mill"),
      ])
    );
    const unread = "We could not read this one. It is tried again by itself.";
    expect(byId("overview.style.product-lamp.state")).toHaveTextContent(unread);
    expect(byId("overview.style.product-mast.state")).toHaveTextContent(unread);
    expect(byId("overview.style.product-mill.state")).toHaveTextContent(
      "No style recorded yet. The team adds it."
    );
    expect(byId("overview.style.summary")).toHaveTextContent(
      "1 has no recorded style. 2 could not be read."
    );
  });

  it("says of an old read when it was made, not that it is the newest", async () => {
    await open(
      styles([
        app("atlas", {
          mirror: { state: "not_fresh", fetched_seconds_ago: 3 * 86_400 },
        }),
        app("boat"),
      ])
    );
    expect(byId("overview.style.product-atlas")).toHaveTextContent(
      "Last read 30 Dec 2026; it may have changed since."
    );
    expect(byId("overview.style.product-boat")).not.toHaveTextContent(
      "may have changed"
    );
  });

  it("tells two products of one name apart by their repository", async () => {
    await open(
      styles([
        app("a", { name: "Shop", repo: "example/shop-web" }),
        app("b", { name: "Shop", repo: "example/shop-phone" }),
      ])
    );
    expect(byId("overview.style.product-a")).toHaveTextContent("shop-web");
    expect(byId("overview.style.product-b")).toHaveTextContent("shop-phone");
  });

  it("says when a product is only named after its repository", async () => {
    await open(styles([unrecorded("mill"), app("atlas")]));
    expect(byId("overview.style.product-mill")).toHaveTextContent(
      "Named after its repository"
    );
    expect(byId("overview.style.product-atlas")).not.toHaveTextContent(
      "Named after"
    );
  });

  it("says what is still being collected beside what it has", async () => {
    await open(
      styles([app("atlas")], {
        unread: [
          { repo: "example/new", state: "reading", retry_after_seconds: 60 },
          { repo: "example/well", state: "unreadable" },
        ],
      })
    );
    expect(byId("overview.style.unread")).toHaveTextContent(
      "We are still collecting 1 more. Try again in a minute. We could not read 1 more: well. It is tried again by itself."
    );
    // There may be more products, so the one known is a row of a list.
    expect(byId("overview.style.product-atlas")).toBeInTheDocument();
  });

  it("says nothing of a product it has not read yet but that it collects", async () => {
    await open(
      styles([], { unread: [{ repo: "example/new", state: "reading" }] })
    );
    expect(document.body).toHaveTextContent("We are still collecting 1 more.");
    expect(document.body).not.toHaveTextContent(/recorded|no product/i);
  });

  it("says so where no product with screens is known", async () => {
    await open(styles([]));
    expect(byId("overview.style.summary")).toHaveTextContent(
      "No product with screens is known in this project."
    );
  });

  it("goes straight to the only product", async () => {
    const only = app("atlas");
    await open(styles([only]), { "/style/atlas": product(only) });
    expect(
      await screen.findByRole("heading", { name: "Atlas" })
    ).toBeInTheDocument();
    expect(byId("overview.style.products")).toBeNull();
    expect(screen.queryByRole("link", { name: "All products" })).toBeNull();
  });
});

describe("a list that cannot be shown", () => {
  it.each([
    [
      "the service that collects the styles does not know the question yet",
      refusal(503, "style_could_not_read", { reason: "coord_unreachable" }),
      "We could not read the styles. This is tried again by itself.",
    ],
    [
      "the styles are still being collected",
      refusal(503, "style_still_reading", { retry_after_seconds: 60 }),
      "We are still collecting this. Try again in a minute.",
    ],
    [
      "the team keeps it back",
      refusal(403, "not_shared_with_you"),
      "The team has not shared this with you.",
    ],
  ])("when %s, it says so", async (_when, answer, sentence) => {
    await open(answer);
    expect(byId("overview.style.error")).toHaveTextContent(sentence);
    expect(document.body).not.toHaveTextContent(/no style recorded|raw words/i);
    expect(plainLanguageViolations(document.body)).toEqual([]);
  });

  it("uses the Overview's own words for a lost connection", async () => {
    await open([]);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn’t load what the products look like."
    );
    expect(document.body).not.toHaveTextContent(/no style recorded/i);
  });
});

describe("the logo in a row", () => {
  it("is fetched once its row is near, by the hash the product names", async () => {
    vi.stubGlobal(
      "URL",
      Object.assign(URL, {
        createObjectURL: vi.fn(() => "blob:logo"),
        revokeObjectURL: vi.fn(),
      })
    );
    const logo = {
      path: "logo.png",
      sha256: sha("b"),
      content_type: "image/png",
      alt: "A red boat",
    };
    const { asked } = await open(
      styles([app("atlas", { logo }), app("boat")]),
      {
        [`/style/atlas/files/${sha("b")}`]: file("x", "image/png"),
      }
    );
    expect(
      await screen.findByRole("img", { name: "A red boat" })
    ).toHaveAttribute("src", "blob:logo");
    expect(asked.filter((p) => p.includes("/files/"))).toHaveLength(1);
  });

  it("says in the row why it is not shown", async () => {
    const logo = { path: "logo.png", sha256: sha("b"), alt: "A red boat" };
    await open(styles([app("atlas", { logo }), app("boat")]), {
      [`/style/atlas/files/${sha("b")}`]: refusal(404, "style_file_not_shown", {
        reason: "too_large",
      }),
    });
    const row = byId("overview.style.product-atlas")!;
    await waitFor(() =>
      expect(row).toHaveTextContent(
        "This picture could not be shown. The file is too large to show here."
      )
    );
    expect(row.querySelector(".sr-only")).toBeNull();
  });
});
