import { render } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isAllowedImageSrc, isLocalImageSrc } from "./image-source";
import { Markdown, type MarkdownComponents } from "./Markdown";

const STORAGE = "https://files.example.test";

afterEach(() => vi.unstubAllEnvs());

const imagesIn = (el: HTMLElement) =>
  [...el.querySelectorAll("img")].map((img) => img.getAttribute("src"));

describe("isLocalImageSrc", () => {
  it("loads same-origin images only", () => {
    expect(isLocalImageSrc("/uploads/diagram.png")).toBe(true);
    expect(isLocalImageSrc("diagram.png")).toBe(true);
  });

  it.each([
    "https://tracker.example/p.gif",
    "//tracker.example/p.gif",
    "/\\tracker.example/p.gif",
    "\\\\tracker.example/p.gif",
    "/\t/tracker.example/p.gif",
    " https://tracker.example/p.gif",
    "data:image/png;base64,AAAA",
    "",
    undefined,
  ])("refuses %j", (src) => {
    expect(isLocalImageSrc(src)).toBe(false);
  });
});

describe("isAllowedImageSrc", () => {
  it("adds the listed origins, matched whole", () => {
    expect(isAllowedImageSrc(`${STORAGE}/a.png?sig=1`, [STORAGE])).toBe(true);
    for (const src of [
      `${STORAGE}.evil.example/a.png`,
      "https://files.example.test@evil.example/a.png",
      "http://files.example.test/a.png",
      "https://files.example.test:8443/a.png",
      "data:image/png;base64,AAAA",
    ]) {
      expect(isAllowedImageSrc(src, [STORAGE]), src).toBe(false);
    }
  });
});

describe("Markdown", () => {
  it("loads images from this site and the storage hosts", () => {
    vi.stubEnv("NEXT_PUBLIC_IMAGE_STORAGE_ORIGINS", STORAGE);
    const own = `${window.location.origin}/b.png`;
    const { container } = render(
      <Markdown>{`![a](/a.png) ![b](${own}) ![c](${STORAGE}/c.png)`}</Markdown>
    );
    expect(imagesIn(container)).toEqual(["/a.png", own, `${STORAGE}/c.png`]);
  });

  it("shows any other image as a link, on the server too", () => {
    const text = "![chart](https://tracker.example/p.gif?q=secret)";
    const { container } = render(<Markdown>{text}</Markdown>);
    expect(imagesIn(container)).toEqual([]);
    const link = container.querySelector("a")!;
    expect(link.textContent).toBe("Image: chart");
    expect(link.getAttribute("href")).toBe(
      "https://tracker.example/p.gif?q=secret"
    );
    expect(link.rel).toContain("noreferrer");
    // The preload hint a server render adds for an image would load it too.
    expect(renderToString(<Markdown>{text}</Markdown>)).not.toMatch(
      /<img|<link/
    );
  });

  it("follows the rule for a reference-style image", () => {
    const { container } = render(
      <Markdown>{"![x][1]\n\n[1]: https://tracker.example/p.gif"}</Markdown>
    );
    expect(imagesIn(container)).toEqual([]);
  });

  it("does not put a link inside a link for a refused badge", () => {
    const { container } = render(
      <Markdown>
        {"[![build](https://badge.example/b.svg)](https://ci.example/)"}
      </Markdown>
    );
    expect(imagesIn(container)).toEqual([]);
    const links = container.querySelectorAll("a");
    expect(links).toHaveLength(1);
    expect(links[0]!.getAttribute("href")).toBe("https://ci.example/");
    expect(links[0]!.textContent).toBe("Image: build");
  });

  it("shows raw HTML as text", () => {
    const { container } = render(
      <Markdown>{'<img src="https://tracker.example/p.gif">'}</Markdown>
    );
    expect(imagesIn(container)).toEqual([]);
  });

  it("keeps the image rule under a caller's own components", () => {
    const components = {
      p: ({ children }: { children?: React.ReactNode }) => (
        <section>{children}</section>
      ),
      // eslint-disable-next-line @next/next/no-img-element -- what the rule must win over
      img: ({ src }: { src?: string }) => <img src={src} alt="" />,
    } as MarkdownComponents;
    const { container } = render(
      <Markdown components={components}>
        {"![x](https://tracker.example/p.gif)"}
      </Markdown>
    );
    expect(container.querySelector("section")).not.toBeNull();
    expect(imagesIn(container)).toEqual([]);
  });

  it("keeps an image's title", () => {
    const { container } = render(<Markdown>{'![a](/a.png "Fig 1")'}</Markdown>);
    expect(container.querySelector("img")?.title).toBe("Fig 1");
  });

  it("renders tables without being asked", () => {
    const { container } = render(<Markdown>{"|a|\n|-|\n|b|"}</Markdown>);
    expect(container.querySelector("table")).not.toBeNull();
  });
});
