/**
 * The check of an SVG that a product declares as its own. It must accept what
 * drawing programs write, or real logos are refused; it must read every cost
 * and every reference off the file, or refuse it.
 */

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import {
  DECLARED_MAX_CHARS,
  DECLARED_MAX_DASHES,
  SvgNotShown,
  SvgUnsafe,
  checkDeclaredSvg,
  pathLength,
} from "./svg-declared";

const parse = (text: string) =>
  new DOMParser().parseFromString(text, "image/svg+xml");
const check = (text: string) => checkDeclaredSvg(text, parse);
const svg = (inner: string, attrs = "") =>
  `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 9 9" ${attrs}>${inner}</svg>`;
const GRADIENT = '<linearGradient id="g"><stop/></linearGradient>';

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

/** qontinui-studio's style/icons/trace.svg and twin.svg, as they are there. */
const DASHED_ICONS = [
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
  <circle cx="4" cy="18" r="1.5"/>
  <circle cx="10" cy="10" r="1.5"/>
  <circle cx="15" cy="14" r="1.5"/>
  <circle cx="20" cy="5" r="1.5"/>
  <path d="M5 17 L9 11 M11 11 L14 13 M16 13 L19 6" stroke-dasharray="1.5 2"/>
</svg>
`,
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
  <rect x="3" y="14" width="7" height="7" rx="1.5"/>
  <rect x="14" y="3" width="7" height="7" rx="1.5" stroke-dasharray="2 2"/>
  <path d="M10 14 L14 10"/>
</svg>
`,
];

/** Wherever in `public/` the app keeps it. */
function earlyAccessPicture(): string {
  const root = path.join(process.cwd(), "public");
  const at = readdirSync(root, { recursive: true, encoding: "utf8" }).find(
    (file) => path.basename(file) === "early-access.svg"
  );
  if (!at) throw new Error("public/ holds no early-access.svg");
  return readFileSync(path.join(root, at), "utf8");
}

describe("a declared drawing is shown", () => {
  it("when it is one of our own", () => {
    for (const text of [UI_BRIDGE_LOGO, earlyAccessPicture(), ...DASHED_ICONS])
      expect(() => check(text)).not.toThrow();
  });

  it.each([
    [
      "a sheet of classes, as Illustrator writes it",
      `<style type="text/css">\n\t.st0{fill:#FFFFFF;stroke:none;}\n\t.st1, .st2 {clip-rule:evenodd;opacity:0.5;fill:url(#g);}\n</style>${GRADIENT}<path class="st0 st1" data-name="Layer 1" d="M0 0"/>`,
    ],
    [
      "a clip path around one shape drawn again, as Illustrator writes it",
      '<defs><rect id="r" width="9" height="9"/></defs><clipPath id="c"><use xlink:href="#r" style="overflow:visible;"/></clipPath><g clip-path="url(#c)"><path d="M0 0h9"/></g>',
    ],
    [
      "a mask, as Sketch writes it",
      '<defs><path id="p" d="M0 0h9v9z"/></defs><mask id="m" fill="white"><use xlink:href="#p"/></mask><use fill="#D8D8D8" xlink:href="#p"/><path fill="red" mask="url(#m)" d="M0 0h9"/>',
    ],
    [
      "groups clipped inside each other, as Figma writes them",
      `<defs><clipPath id="c"><rect width="9" height="9" fill="white"/></clipPath></defs>${'<g clip-path="url(#c)">'.repeat(6)}${'<path d="M0 0"/>'.repeat(500)}${"</g>".repeat(6)}`,
    ],
    [
      "what Inkscape notes down for itself",
      `<g xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" xmlns:sodipodi="http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd" xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:cc="http://creativecommons.org/ns#" inkscape:label="x" sodipodi:role="line"><sodipodi:namedview pagecolor="#fff" onresize="0"><inkscape:grid type="xygrid"/></sodipodi:namedview><metadata><rdf:RDF><cc:Work rdf:about="https://a.test/"><odd xmlns="urn:odd" src="//a.test"/></cc:Work></rdf:RDF></metadata><path style="marker:none;mix-blend-mode:normal;stroke-dasharray:none;-inkscape-stroke:none" d="M0 0"/></g>`,
    ],
    [
      "a declaration of names that nothing uses",
      '<g xmlns:v="https://a.test/any"><path d="M0 0"/></g>',
    ],
    [
      "a gradient that takes over another one's stops",
      '<linearGradient id="a"><stop offset=".5" stop-color="rgb(1, 2, 3)"/></linearGradient><radialGradient id="b" xlink:href="#a" fx="1" gradientTransform="matrix(1 0 0 1 0 0)"/><rect style="fill:url(#b) red"/>',
    ],
    [
      "text with a typeface's name",
      '<text x="1 2 3" y="4" font-family="\'Studio Inter\', sans-serif" letter-spacing="-0.02em"><tspan dx="1">Q</tspan></text>',
    ],
  ])("with %s", (_, inner) => {
    expect(() => check(svg(inner))).not.toThrow();
  });

  it("with an XML declaration, and notes around the drawing", () => {
    const text = `<?xml version="1.0" encoding="utf-8"?>\n<!-- Generator: a program -->\n${svg("", 'version="1.1" id="Layer_1" width="210mm" xml:space="preserve" style="enable-background:new 0 0 9 9;"')}\n<!-- end -->`;
    expect(() => check(text)).not.toThrow();
  });
});

describe("a declared drawing is called unsafe", () => {
  it.each([
    ["a script", "<script>alert(1)</script>"],
    [
      "a script among a program's notes",
      '<r:RDF xmlns:r="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><script>alert(1)</script></r:RDF>',
    ],
    ["an event handler", '<rect onload="alert(1)"/>'],
    ["a script's address", '<set to=" java&#10;script:alert(1)"/>'],
    ["a list of addresses", '<set values="#a;javascript:alert(1)"/>'],
    ["a picture from elsewhere", '<image href="https://a.test/x.png"/>'],
    ["a part of another file", '<use href="other.svg#s"/>'],
    ["a part of another file, in xlink", '<use xlink:href="//a.test/x#s"/>'],
    ["a paint from elsewhere", '<rect fill="url(https://a.test/x#g)"/>'],
    [
      "a paint from elsewhere in a style",
      '<rect style="fill:URL( //a.test)"/>',
    ],
    ["an imported sheet", "<style>@import '//a.test/x.css';</style>"],
    ["a sheet imported by url", "<style>@import url(//a.test/x);</style>"],
    [
      "a typeface from elsewhere",
      "<style>@font-face{font-family:x;src:url('//a.test/x')}</style>",
    ],
  ])("with %s", (_, inner) => {
    expect(() => check(svg(inner))).toThrow(SvgUnsafe);
  });

  it("with a sheet named outside the root", () => {
    expect(() =>
      check(`<?xml-stylesheet href="//a.test/x.css"?>${svg("")}`)
    ).toThrow(SvgUnsafe);
  });

  it("also when it has a document type", () => {
    const type =
      '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">';
    for (const inner of [
      "<script>1</script>",
      '<g onclick="1"/>',
      '<image xlink:href="//a.test/x"/>',
    ])
      expect(() => check(type + svg(inner))).toThrow(SvgUnsafe);
    expect(() => check(type + svg("<!-- no <script> -->"))).toThrow(
      SvgNotShown
    );
  });
});

describe("a declared drawing cannot be judged", () => {
  it.each([
    // A kind of element that is not in the form.
    [
      "a label that begins like a script, or that names an address",
      '<g label="JavaScript: notes" data-of="url(https://a.test)" requiredFeatures=""/>',
    ],
    [
      "a typeface it brings along",
      "<style>@font-face{src:url(data:application/octet-stream;base64,AA)}</style>",
    ],
    [
      "an address in a comment of its sheet",
      "<style>/* @import url(https://a.test) */</style>",
    ],
    ["a note of another program", '<g xmlns:v="urn:v" v:href="//a.test"/>'],
    ["a page inside the drawing", "<foreignObject/>"],
    ["a link", '<a href="#x"><rect/></a>'],
    ["an animation", '<rect><animate attributeName="x" to="1"/></rect>'],
    ["a filter", '<filter id="f"><feFlood/></filter>'],
    ["a pattern", '<pattern id="p" width="1" height="1"/>'],
    ["a part with its own view", '<symbol id="s"/>'],
    ["a drawing inside the drawing", "<svg/>"],
    ["a picture it brings along", '<image href="data:image/png;base64,AAAA"/>'],
    [
      "an element of a page",
      '<style xmlns="http://www.w3.org/1999/xhtml">.a{fill:red}</style>',
    ],
    ["an element of an unknown kind", '<g xmlns="https://a.test/any"/>'],
    ["an attribute of an unknown kind", '<g xmlns:v="urn:v" v:a="1"/>'],
    ["an attribute that is not known", '<g requiredFeatures="x"/>'],
    [
      "a sheet among a program's notes",
      '<metadata><r:RDF xmlns:r="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><r:li><style>rect{stroke-dasharray:.0001}</style></r:li></r:RDF></metadata>',
    ],
    [
      "a page's sheet among a program's notes",
      '<r:RDF xmlns:r="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><style xmlns="http://www.w3.org/1999/xhtml">*{}</style></r:RDF>',
    ],
    // A style sheet.
    ["a sheet with an element's name", "<style>rect{fill:red}</style>"],
    ["a sheet with an id", "<style>#a{fill:red}</style>"],
    ["a sheet with a class in a class", "<style>.a .b{fill:red}</style>"],
    ["a sheet with a comment", "<style>/* x */.a{fill:red}</style>"],
    [
      "a sheet with a quote",
      `<linearGradient id="g"/><style>.a{fill:url("#g")}</style>`,
    ],
    ["a sheet with an escape", "<style>.a{fi\\6cl:red}</style>"],
    ["a sheet with a rule for some screens", "<style>@media all{}</style>"],
    ["a sheet with a rule in a rule", "<style>.a{fill:red;{mask:x}</style>"],
    ["a sheet with a rule left open", "<style>.a{fill:red</style>"],
    ["a sheet with dashes", "<style>.a{stroke-dasharray:1}</style>"],
    ["a sheet with a mask", "<style>.a{mask:none}</style>"],
    ["a sheet with a typeface", "<style>.a{font-family:x}</style>"],
    ["a sheet with a name beside a value", "<style>.a{fill:red blue}</style>"],
    // An element's own style, and its attributes.
    ["a style that is no paint", '<rect style="position:fixed"/>'],
    ["a variable in a style", '<rect style="--x:1"/>'],
    ["a variable's value", '<rect fill="var(--x)"/>'],
    ["a comment in a style", '<rect style="fill/**/:red"/>'],
    ["an escape in a style", '<rect style="fill:\\72 ed"/>'],
    ["a space that CSS does not know", '<rect style="\u00a0fill:red"/>'],
    ["a marker", '<path marker-end="url(#m)" d="M0 0"/>'],
    ["a mask in a style", '<mask id="m"/><rect style="mask:url(#m)"/>'],
    ["a clip path in a style", '<rect style="clip-path:none"/>'],
    ["a function in an attribute", '<rect width="calc(1px)"/>'],
    [
      "a paint longer than any program writes it",
      `<rect fill="red${" ".repeat(1000)}"/>`,
    ],
    // What a reference may name.
    ["a paint that is no gradient", '<rect id="r"/><rect fill="url(#r)"/>'],
    ["a paint that is not there", '<rect fill="url(#none)"/>'],
    ["a paint in capitals", '<rect id="r"/><rect fill="URL(#r)"/>'],
    ["a sheet's paint that is no gradient", "<style>.a{fill:url(#x)}</style>"],
    [
      "a name in two spellings",
      '<linearGradient id="a"/><rect fill="url(#%61)"/>',
    ],
    ["a group drawn again", '<g id="a"/><use href="#a"/>'],
    [
      "a part drawn again that draws a part again",
      '<rect id="r"/><use id="a" href="#r"/><use href="#a"/>',
    ],
    ["text drawn again", '<text id="t">x</text><use href="#t"/>'],
    [
      "a shape in a program's notes drawn again",
      '<g xmlns:s="http://www.serif.com/"><s:a id="a"/></g><use href="#a"/>',
    ],
    ["a name that stands twice", '<rect id="a"/><g id="a"/>'],
    [
      "a name that stands twice, once in a program's notes",
      '<rect id="a"/><g xmlns:s="http://www.serif.com/"><s:a id="a"/></g>',
    ],
    [
      "a gradient of a gradient of a gradient",
      '<linearGradient id="a"/><linearGradient id="b" href="#a"/><linearGradient id="c" href="#b"/>',
    ],
    ["a gradient of itself", '<linearGradient id="a" xlink:href="#a"/>'],
    ["a mask that is a shape", '<rect id="a"/><rect mask="url(#a)"/>'],
    [
      "a mask that is masked",
      '<mask id="m"/><mask id="n" mask="url(#m)"/><rect mask="url(#n)"/>',
    ],
    [
      "a mask that holds a clipped group",
      '<clipPath id="c"/><mask id="m"><g clip-path="url(#c)"/></mask>',
    ],
    ["a mask of itself", '<mask id="m"><rect mask="url(#m)"/></mask>'],
    [
      "a masked shape drawn again",
      '<mask id="m"/><rect id="r" mask="url(#m)"/><use href="#r"/>',
    ],
    // Dashes.
    ["dashes that are no plain numbers", '<path stroke-dasharray="1 2em"/>'],
    ["dashes with two commas", '<path stroke-dasharray="1,,2"/>'],
    ["dashes with an open number", '<path stroke-dasharray="1."/>'],
    ["dashes of no length", '<path stroke-dasharray="0 0"/>'],
    ["dashed text", '<g stroke-dasharray="9"><text>x</text></g>'],
    [
      "dashes of another length than they say",
      '<path pathLength="1" d="M0 0h1"/><path stroke-dasharray="9" d="M0 0h1"/>',
    ],
    [
      "dashes that do not grow with the drawing",
      '<path style="vector-effect:non-scaling-stroke" stroke-dasharray="9" d="M0 0h1"/>',
    ],
    ["a dashed shape in per cent", '<circle r="50%" stroke-dasharray="9"/>'],
  ])("with %s", (_, inner) => {
    expect(() => check(svg(inner))).toThrow(SvgNotShown);
  });

  it("with a document type, and when it is no drawing at all", () => {
    for (const text of [
      // Each of these can hide a script that no check finds.
      `<!DOCTYPE svg [<!ENTITY a "<script>1</script>">]>${svg("&a;")}`,
      `<!DOCTYPE svg>${svg("")}`,
      `<?xml-stylesheet href="#s"?>${svg("")}`,
      `<?odd x?>${svg("")}`,
      "<html><svg/></html>",
      "<svg>",
      "<svg/>",
    ])
      expect(() => check(text)).toThrow(SvgNotShown);
  });
});

describe("a declared drawing is no more than a page can take", () => {
  const rects = (n: number, attrs = "") => `<rect ${attrs}/>`.repeat(n);

  it.each([
    ["shapes", (n: number) => rects(n), 9_990],
    ["letters", (n: number) => `<text>${"x".repeat(n)}</text>`, 3_999],
    [
      "shapes with a gradient",
      (n: number) => GRADIENT + rects(n, 'fill="url(#g)"'),
      1_815,
    ],
    [
      "shapes in a group with a gradient",
      (n: number) => `${GRADIENT}<g style="stroke:url(#g)">${rects(n)}</g>`,
      1_815,
    ],
    [
      "shapes with a gradient in a sheet",
      (n: number) =>
        `${GRADIENT}<style>.a{fill:url(#g)}</style>${rects(n, 'class="a"')}`,
      1_815,
    ],
    [
      "shapes that are see-through",
      (n: number) => rects(n, 'opacity=".99"'),
      2_855,
    ],
    [
      "shapes that are see-through in a sheet",
      (n: number) => `<style>.a{opacity:.5}</style>${rects(n)}`,
      2_855,
    ],
    [
      "shapes drawn again",
      (n: number) => `<rect id="r"/>${'<use href="#r"/>'.repeat(n)}`,
      6_660,
    ],
    [
      "shapes drawn again with a gradient",
      (n: number) =>
        `${GRADIENT}<rect id="r"/>${'<use fill="url(#g)" href="#r"/>'.repeat(n)}`,
      1_664,
    ],
    [
      "signs of one path",
      (n: number) => `<path d="${"M1 1L9 9".repeat(n)}"/>`,
      17_300,
    ],
    [
      "signs of a path drawn again",
      (n: number) =>
        `<path id="a" d="${"M1 1L9 9".repeat(5_000)}"/>${'<use href="#a"/>'.repeat(n)}`,
      9,
    ],
    [
      "shapes in a mask that fifty groups have",
      (n: number) =>
        `<mask id="m"><g>${rects(n)}</g></mask>${'<g mask="url(#m)"/>'.repeat(50)}`,
      194,
    ],
    [
      "masked groups",
      (n: number) =>
        `<clipPath id="c"/><mask id="m"/>${'<g clip-path="url(#c)"/><g mask="url(#m)"/>'.repeat(n)}`,
      25,
    ],
    [
      "groups in each other",
      (n: number) => "<g>".repeat(n) + "</g>".repeat(n),
      49,
    ],
  ])("counts %s", (_, inner, most) => {
    expect(() => check(svg(inner(most)))).not.toThrow();
    expect(() => check(svg(inner(Math.ceil(most * 1.02) + 5)))).toThrow(
      SvgNotShown
    );
  });

  it.each([
    ["a line", (list: string) => `<line x2="100" ${list}/>`],
    ["a path", (list: string) => `<path d="M0 0H100" ${list}/>`],
    ["a line in a dashed group", (l: string) => `<g ${l}><line x2="100"/></g>`],
    [
      "a line in a group, in a style",
      (l: string) =>
        `<g ${l.replace(/stroke-dasharray="(.*)"/, 'style="stroke-dasharray:$1"')}><g><line x2="100"/></g></g>`,
    ],
    [
      "a line with wider dashes in a finely dashed group",
      (l: string) => `<g ${l}><line x2="100" stroke-dasharray="99"/></g>`,
    ],
    [
      "a line drawn again with dashes",
      (l: string) => `<line id="a" x2="100"/><use href="#a" ${l}/>`,
    ],
    ["a rectangle", (l: string) => `<rect width="30" height="20" ${l}/>`],
    [
      "lines in a mask",
      (l: string) =>
        `<mask id="m"><line x2="25" ${l}/></mask>${'<g mask="url(#m)"/>'.repeat(3)}`,
    ],
  ])("counts the dashes of %s", (_, inner) => {
    // On a length of 100. A dash and the gap behind it are one.
    const dashed = (n: number) =>
      svg(
        inner(`stroke-dasharray="${100 / n},${50 / n} ${25 / n}, ${25 / n}"`)
      );
    expect(() => check(dashed(DECLARED_MAX_DASHES - 5))).not.toThrow();
    expect(() => check(dashed(DECLARED_MAX_DASHES + 5))).toThrow("dashes");
  });

  it("does not count the dashes that a shape turns off", () => {
    expect(() =>
      check(
        svg(
          '<g stroke-dasharray=".001"><line x2="900" stroke-dasharray="none"/></g>'
        )
      )
    ).not.toThrow();
  });

  it("does not parse a text over the limit", () => {
    let parsed = 0;
    const counted = (text: string) => {
      parsed += 1;
      return parse(text);
    };
    const long = svg(" ".repeat(DECLARED_MAX_CHARS));
    expect(() => checkDeclaredSvg(long, counted)).toThrow(SvgNotShown);
    expect(parsed).toBe(0);
  });

  it.each([
    [
      "a transform of spaces",
      `<g transform="scale(1)${" ".repeat(150_000)}x"/>`,
    ],
    ["a sheet of classes", `<style>${".a,".repeat(150_000)}</style>`],
    ["a path of points", `<path d="${"1.".repeat(150_000)}"/>`],
    [
      "a long dashed path named nine thousand times",
      `<path id="a" d="${"h1".repeat(20_000)}"/><g stroke-dasharray="1e9">${'<use href="#a"/>'.repeat(9_000)}</g>`,
    ],
  ])(
    "checks %s in one pass",
    (_, inner) => {
      const text = svg(inner);
      parse(text);
      const before = process.cpuUsage().user;
      try {
        check(text);
      } catch {
        // Whether it is accepted is not the question here.
      }
      // Counted in processor time, whatever else the machine is doing.
      expect((process.cpuUsage().user - before) / 1e6).toBeLessThan(10);
    },
    300_000
  );
});

describe("the length of a path is never less than a browser's", () => {
  it.each([
    // Travelled without a number that says so.
    ["M6 0L0 0z L0 0z L0 0z", 36],
    ["M1 2l3 4", 5],
    ["M1 2 4 6m0 0 3 4", 10],
    ["M0 0H-3V4h3v-4", 14],
    // By way of their control points.
    ["M0 0C3 4 3 4 6 8", 10],
    ["M0 0c0 4 3 4 3 0", 11],
    ["M0 0C0 0 3 4 3 4S6 8 6 8", 10],
    ["M0 0c0 0 0 0 3 4s3 4 3 4", 10],
    ["M0 0Q3 4 6 8", 10],
    // Each point is as far behind the last one as the one before it.
    ["M0 0Q3 4 0 0T0 0T0 0", 30],
    ["M0 0S3 4 3 4", 5],
    // An ellipse is no longer than a circle around it, widened where needed.
    ["M0 0A1 1 0 0 1 2 0", 2 * Math.PI],
    ["M0 0A1 5 0 1 0 0 1", 10 * Math.PI],
    ["M0 0A1 2 0 1 0 0 200", 400 * Math.PI],
    ["M0 0a1 1 0 012 0", 2 * Math.PI],
    ["M0 0A0 5 0 0 1 3 4", 5],
    // Numbers written without spaces.
    ["M0-1L0-.5.5-.5 1e1-.5", 0.5 + 0.5 + 9.5],
  ])("%s", (d, length) => {
    expect(pathLength(d)).toBeCloseTo(length, 6);
  });
});
