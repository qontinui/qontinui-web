import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { CHAPTERS } from "./chapters";
import { Film } from "./composition";

const frame = vi.hoisted(() => ({ now: 0 }));

vi.mock("remotion", () => ({
  useCurrentFrame: () => frame.now,
  useVideoConfig: () => ({ fps: 1, width: 1920, height: 1080 }),
}));

describe("the label in the film", () => {
  it.each(CHAPTERS.map((chapter) => [chapter.id, chapter.from + 1] as const))(
    "says in %s whose price it is and what is invented",
    (_id, second) => {
      frame.now = second;
      const film = document.createElement("div");
      film.innerHTML = renderToStaticMarkup(<Film />);
      expect(film.querySelector(".qf-example")?.textContent).toBe(
        "Example project. The price is ours, plus VAT; company, people and days are invented."
      );
    }
  );
});
