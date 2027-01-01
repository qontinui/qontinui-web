// @vitest-environment node
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => "/play",
}));
vi.mock("@/contexts/auth-context", () => ({
  useAuth: () => ({ user: null, loading: false }),
}));

import * as game from "./game";
import { PlayPage } from "./play-page";

let html = "";
beforeAll(() => {
  html = renderToStaticMarkup(<PlayPage />);
});
const text = () =>
  html
    .replace(/<[^>]+>/g, "")
    .replaceAll("&#x27;", "'")
    .replaceAll("&amp;", "&");

describe("the server's HTML", () => {
  it("has the whole first screen: what it is, the price, and three answers with their amounts", () => {
    for (const words of [
      "Advertising game by Qontinui, for businesses only.",
      "Can your team keep up?",
      "About $42,000 plus VAT is the price we really ask",
      "We have not finished a project at this price yet.",
      "What makes Halvorn look better here",
      "Whom do you take from other projects?",
      "$22,000 a month",
      "$39,000 a month",
      "$59,000 a month",
      "was done in time for $164,060 in all",
    ]) {
      expect(text()).toContain(words);
    }
    expect(html.match(/<h1\b/g)).toHaveLength(1);
  });
  it("says directly under the question how long a game takes and that every decision can be undone", () => {
    expect(html).toMatch(
      /Whom do you take from other projects\?<\/h2><p[^>]*>About five minutes\. You can undo every decision\.<\/p>/
    );
  });
  it("says on a phone directly below the three answers what makes Halvorn look better", () => {
    const answers = html.lastIndexOf("qp-team");
    const next = html.slice(html.indexOf("</button>", answers) + 9);
    expect(next).toMatch(
      /^<\/div><p class="qp-favours qp-narrow">What makes Halvorn look better here/
    );
  });
  it("takes no press before the page's script is there, and says what it waits for", () => {
    const answers = html.match(/<button[^>]*qp-team[^>]*>/g) ?? [];
    expect(answers).toHaveLength(3);
    for (const answer of answers) expect(answer).toContain("disabled");
    expect(text()).toContain("The game is loading.");
    expect(html).toMatch(
      /<noscript>.*The game needs JavaScript\..*<\/noscript>/
    );
  });
  it("has the site's header without its call to start a project", () => {
    expect(text()).not.toContain("Start a project");
    expect(html).toContain('href="/work"');
    expect(html).toContain('href="/impressum"');
  });
  it("leads to the figures directly below what makes Halvorn look better, and counts them", () => {
    expect(text()).toMatch(
      /And we chose the size of the program\.How we chose the figures71 figures and rules: /
    );
  });
  it("never plays a visitor's list: the same page comes out every time", () => {
    const played = game.PLAYED.size(game.stateAt([], 0).f);
    expect(renderToStaticMarkup(<PlayPage />)).toBe(html);
    expect(game.PLAYED.size(game.stateAt([], 0).f)).toBe(played);
  });
});
