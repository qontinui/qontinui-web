// @vitest-environment jsdom
import type { ResolvedMetadata } from "next";
import { isHTTPAccessFallbackError } from "next/dist/client/components/http-access-fallback/http-access-fallback";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

// `notFound` stays Next's own: what it throws is what makes the answer a 404.
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => "/",
}));
vi.mock("@/contexts/auth-context", () => ({
  useAuth: () => ({ user: null, loading: false }),
}));

import Home from "../../page";
import Play, { generateMetadata } from "../../play/page";
import { TITLE } from "./words";

afterEach(() => vi.unstubAllEnvs());

/** One request for both pages, as the server answers it. */
function request(value: string | undefined) {
  vi.stubEnv("PLAY_GAME_OFF", value);
  const home = document.createElement("div");
  home.innerHTML = renderToStaticMarkup(<Home />);
  const answer = (render: () => unknown) => {
    try {
      return render();
    } catch (error) {
      if (!isHTTPAccessFallbackError(error)) throw error;
      return error.digest;
    }
  };
  return {
    home,
    play: answer(() => renderToStaticMarkup(<Play />)),
    about: answer(() =>
      generateMetadata({}, Promise.resolve({} as ResolvedMetadata))
    ),
  };
}
const NOT_FOUND = expect.stringMatching(/;404$/);

describe("the switch of the game", () => {
  it("takes the page and the link to it away, and leaves the rest of the landing page as it is", () => {
    const on = request(undefined);
    expect(on.play).toContain(TITLE);
    expect(on.home.querySelectorAll('a[href="/play"]')).toHaveLength(1);

    const off = request("1");
    expect(off.play).toEqual(NOT_FOUND);
    expect(off.about).toEqual(NOT_FOUND);
    expect(off.home.querySelector('a[href*="play"]')).toBeNull();

    on.home.querySelector(".ql-own")?.remove();
    expect(off.home.innerHTML).toBe(on.home.innerHTML);

    // It is read again for every visitor: nothing has to be built anew to switch the page on.
    expect(request(undefined).play).toContain(TITLE);
  });

  it.each(["", "0"])("leaves the game on at %j", (value) => {
    const { home, play } = request(value);
    expect(play).toContain(TITLE);
    expect(home.querySelector('a[href="/play"]')).not.toBeNull();
  });
});
