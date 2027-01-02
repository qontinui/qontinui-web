/**
 * The profile for a file a product declares as its own. It must accept what
 * drawing programs write, or real logos are refused, and still nothing that
 * runs or that reaches outside the file.
 */

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import {
  DECLARED_PROFILE,
  PUBLISHED_PROFILE,
  SvgRefused,
  checkSvg,
} from "./svg-allowlist";

const parse = (text: string) =>
  new DOMParser().parseFromString(text, "image/svg+xml");
const check = (text: string) => checkSvg(text, DECLARED_PROFILE, parse);
const svg = (inner: string, attrs = "") =>
  `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 9 9" ${attrs}>${inner}</svg>`;

/** ui-bridge's docs-site/static/media/brand/logo.svg, as it is there. */
const UI_BRIDGE_LOGO = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="100" height="100">
  <defs>
    <linearGradient id="grad" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" style="stop-color:#2563eb;stop-opacity:1" />
      <stop offset="100%" style="stop-color:#60a5fa;stop-opacity:1" />
    </linearGradient>
  </defs>
  <rect x="10" y="10" width="80" height="80" rx="12" fill="url(#grad)"/>
  <path d="M30 35 L50 35 M30 50 L70 50 M30 65 L60 65" stroke="white" stroke-width="6" stroke-linecap="round"/>
  <circle cx="75" cy="35" r="8" fill="white"/>
</svg>
`;

/** Wherever in `public/` the app keeps it. */
function earlyAccessPicture(): string {
  const root = path.join(process.cwd(), "public");
  const at = readdirSync(root, { recursive: true, encoding: "utf8" }).find(
    (file) => path.basename(file) === "early-access.svg"
  );
  if (!at) throw new Error("public/ holds no early-access.svg");
  return readFileSync(path.join(root, at), "utf8");
}

describe("a declared file's profile accepts", () => {
  it("the two real drawings that the published profile refuses", () => {
    for (const text of [UI_BRIDGE_LOGO, earlyAccessPicture()]) {
      expect(() => checkSvg(text, PUBLISHED_PROFILE, parse)).toThrow(
        SvgRefused
      );
      expect(check(text).root.localName).toBe("svg");
    }
  });

  it.each([
    [
      "clip paths, masks and patterns named by id",
      '<defs><clipPath id="c" clipPathUnits="userSpaceOnUse"><rect width="9" height="9"/></clipPath><mask id="m" maskUnits="objectBoundingBox"><path d="M0 0h9" fill="white"/></mask><pattern id="p" patternUnits="userSpaceOnUse" width="2" height="2"><circle r="1"/></pattern></defs><g clip-path="url(#c)" mask="url(\'#m\')"><path d="M0 0h9" fill="url(#p) red"/></g>',
    ],
    [
      "a part drawn again, in both spellings",
      '<symbol id="s" viewBox="0 0 1 1"><circle r="1"/></symbol><use href="#s" x="1"/><use xlink:href="#s" transform="scale(2)"/>',
    ],
    [
      "a gradient that takes over another one's stops",
      '<linearGradient id="a"><stop offset=".5" stop-color="rgb(1, 2, 3)"/></linearGradient><radialGradient id="b" xlink:href="#a" fx="1" gradientTransform="matrix(1 0 0 1 0 0)"/>',
    ],
    [
      "text with a typeface's name",
      '<text x="1 2 3" y="4" font-family="\'Studio Inter\', sans-serif" letter-spacing="-0.02em"><tspan dx="1">Q</tspan></text>',
    ],
    [
      "a sheet of plain rules",
      '<style type="text/css">/* made by a program */ .st0{fill:#fff;stroke:none} .st1, #a { clip-path: url(#c); }</style><path class="st0 st1" data-name="Layer 1" d="M0 0"/>',
    ],
  ])("%s", (_, inner) => {
    expect(() => check(svg(inner))).not.toThrow();
  });

  it("an XML declaration, and notes around the drawing", () => {
    const text = `<?xml version="1.0" encoding="utf-8"?>\n<!-- Generator: a program -->\n${svg("", 'version="1.1" id="Layer_1" width="210mm" xml:space="preserve" style="enable-background:new 0 0 9 9;"')}\n<!-- end -->`;
    expect(() => check(text)).not.toThrow();
  });
});

describe("a declared file's profile refuses", () => {
  it.each([
    ["a script", "<script>alert(1)</script>"],
    [
      "a page inside the drawing",
      '<foreignObject><div xmlns="http://www.w3.org/1999/xhtml">x</div></foreignObject>',
    ],
    ["an event handler", '<rect onload="alert(1)"/>'],
    ["a link", '<a href="#x"><rect/></a>'],
    ["a picture from elsewhere", '<image href="https://a.test/x.png"/>'],
    ["a part of another file", '<use href="other.svg#s"/>'],
    ["a part of another file, in xlink", '<use xlink:href="//a.test/x#s"/>'],
    ["a script's address", '<use href="javascript:alert(1)"/>'],
    ["a paint from elsewhere", '<rect fill="url(https://a.test/x#g)"/>'],
    [
      "a paint from elsewhere beside one of its own",
      '<rect fill="url(#g) url(//a.test/x)"/>',
    ],
    ["a style from elsewhere", '<rect style="fill:url(//a.test/x#g)"/>'],
    ["an escape in a style", '<rect style="fill:\\75rl(//a.test/x)"/>'],
    ["a style that is no paint", '<rect style="position:fixed"/>'],
    ["a variable in a style", '<rect style="--x:1"/>'],
    ["an imported sheet", "<style>@import '//a.test/x.css';</style>"],
    [
      "a typeface from elsewhere",
      "<style>@font-face{font-family:x;src:url(//a.test/x)}</style>",
    ],
    ["a rule inside a rule", "<style>.a{.b{fill:red}}</style>"],
    ["a rule left open", "<style>.a{fill:red</style>"],
    ["an animation", '<rect><animate attributeName="x" to="1"/></rect>'],
    ["a filter", '<filter id="f"><feImage href="#a"/></filter>'],
    ["a drawing inside the drawing", "<svg/>"],
    [
      "a name of another namespace",
      '<g xmlns:i="http://www.inkscape.org/namespaces/inkscape" i:label="x"/>',
    ],
  ])("%s", (_, inner) => {
    expect(() => check(svg(inner))).toThrow(SvgRefused);
  });

  it("parts that draw parts that draw parts", () => {
    expect(() =>
      check(
        svg(
          '<g id="a"><rect/></g><g id="b"><use href="#a"/><use href="#a"/></g><use href="#b"/>'
        )
      )
    ).toThrow(SvgRefused);
    expect(() => check(svg('<g id="a"><use href="#a"/></g>'))).toThrow(
      SvgRefused
    );
  });

  it("a DTD, a sheet named outside the root, and what is no drawing", () => {
    expect(() => check(`<!DOCTYPE svg [<!ENTITY a "b">]>${svg("")}`)).toThrow(
      SvgRefused
    );
    expect(() =>
      check(`<?xml-stylesheet href="//a.test/x.css"?>${svg("")}`)
    ).toThrow(SvgRefused);
    expect(() => check("<html><svg/></html>")).toThrow(SvgRefused);
    expect(() => check("<svg>")).toThrow(SvgRefused);
  });
});
