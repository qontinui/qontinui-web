/**
 * Whether an SVG that a product's own repository declares may be shown, in an
 * `<img>` with a `data:` address and nowhere else.
 *
 * Somebody else drew it, so it may hold anything. This accepts one small form
 * of which every cost and every reference can be read off the file, and refuses
 * the rest: shapes, text, gradients, a few masks and clip paths, a `<use>` of
 * one shape, and a style sheet of plain class rules. Nothing in that form
 * repeats more than one step deep, so what a file draws is a sum of plain
 * numbers. {@link DECLARED_MAX_SHAPES} and {@link DECLARED_MAX_DASHES} limit it.
 *
 * A refusal is one of two kinds. {@link SvgUnsafe}: this check found a script,
 * an event handler or an outside address. {@link SvgNotShown}: it cannot judge
 * the file, which may hold one all the same. There are more ways to hide one
 * than any check knows, so the second kind never speaks for a file.
 */

import { SVG_NS, type XmlParse } from "./svg-allowlist";

const XHTML_NS = "http://www.w3.org/1999/xhtml";
const XLINK_NS = "http://www.w3.org/1999/xlink";
const XML_NS = "http://www.w3.org/XML/1998/namespace";
const XMLNS_NS = "http://www.w3.org/2000/xmlns/";
/** What drawing programs note down for themselves. A browser draws none of it,
 *  so it is skipped with everything in it. */
const NOTES: ReadonlySet<string | null> = new Set([
  "http://www.inkscape.org/namespaces/inkscape",
  "http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd",
  "http://www.openswatchbook.org/uri/2009/osb",
  "http://www.bohemiancoding.com/sketch/ns",
  "http://www.serif.com/",
  "http://www.w3.org/1999/02/22-rdf-syntax-ns#",
  "http://creativecommons.org/ns#",
  "http://web.resource.org/cc/",
  "http://purl.org/dc/elements/1.1/",
  // An AI mark is written in this one.
  "adobe:ns:meta/",
]);

/** It holds something that a picture should not hold. */
export class SvgUnsafe extends Error {
  override name = "SvgUnsafe";
}

/** It cannot be judged here, or there is too much of it. It may be unsafe. */
export class SvgNotShown extends Error {
  override name = "SvgNotShown";
}

/** The longest text that is parsed at all. The largest icon in our own
 *  repositories has 222,000 characters and the largest drawing 779,000. */
export const DECLARED_MAX_CHARS = 1024 * 1024;
/** The most a file may draw, counted in plain shapes. Measured in Chromium at
 *  352 x 176 and at 704 x 352 pixels, with 51 kinds of drawings that are each as
 *  large as these limits allow. The slowest, fifty masks of letters, took 3.2 to
 *  5.2 s, and no other more than 3.6 s. */
export const DECLARED_MAX_SHAPES = 20_000;
/** The most dashes in a whole drawing. At 96 x 96 pixels, 10,000 wide ones with
 *  square caps took Chromium 0.5 s, and 30,000 took 5.7 s. */
export const DECLARED_MAX_DASHES = 10_000;
/** The most elements that are masked or clipped. */
export const DECLARED_MAX_MASKED = 50;
/** The deepest an element may stand. Every group that is see-through takes the
 *  room of the whole picture while what is in it is drawn. */
export const DECLARED_MAX_DEPTH = 50;

/** What one element takes, in plain shapes. */
const GRADIENT_SHAPES = 10;
/** A letter may be a drawing of its own: 15,000 large Han letters with an
 *  outline took Chromium 6 s, and the 3,999 that this allows took 1.4 s. */
const LETTER_SHAPES = 5;
const SEE_THROUGH_SHAPES = 5;
/** One long outline takes longer than many short ones: one curve of 139,000
 *  signs took Chromium 2.5 s, and 948 paths of 1,000 signs took 1.4 s. */
const shapesIn = (chars: number) =>
  Math.floor(chars / 200 + (chars / 1000) ** 2);

const OUTLINES: ReadonlySet<string> = new Set([
  "path",
  "circle",
  "ellipse",
  "rect",
  "line",
  "polyline",
  "polygon",
]);
const TEXT: ReadonlySet<string> = new Set(["text", "tspan"]);
const GRADIENTS: ReadonlySet<string> = new Set([
  "linearGradient",
  "radialGradient",
]);
const HOLDERS: ReadonlySet<string> = new Set(["mask", "clipPath"]);
const ELEMENTS: ReadonlySet<string> = new Set([
  ...OUTLINES,
  ...TEXT,
  ...GRADIENTS,
  ...HOLDERS,
  "g",
  "defs",
  "stop",
  "use",
  "style",
  "title",
  "desc",
  "metadata",
]);

// ---------------------------------------------------------------------------
// Values. Each grammar admits only what a browser reads in the same way: no
// quotes but around a typeface's name, no comment, no escape, no function but a
// colour's, and only the white space that CSS knows.
// ---------------------------------------------------------------------------

const S = "[ \\t\\r\\n\\f]";
const N = "[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)(?:[eE][+-]?\\d+)?";
const whole = (source: string, flags = "") =>
  new RegExp(`^${S}*(?:${source})${S}*$`, flags);

const COLOUR_SOURCE =
  "#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})|[a-z]+|(?:rgb|hsl)a?\\([0-9.,%/ deg+-]*\\)";
const COLOUR = whole(COLOUR_SOURCE, "i");
/** A paint of the same file, with the colour that stands in for it. */
const PAINT_SERVER = whole(
  `url\\(${S}*(["']?)#([^\\s%"'()\\\\<>]+)\\1${S}*\\)(?:${S}+(?:${COLOUR_SOURCE}))?`,
  "i"
);
/** As one of those, and nothing behind it. */
const PART = whole(`url\\(${S}*(["']?)#([^\\s%"'()\\\\<>]+)\\1${S}*\\)`);
const LENGTH = whole(`${N}(?:px|%|em|ex|rem|pt|pc|mm|cm|in)?`);
const WORDS = /^[\w.,% \t\r\n\f+-]+$/;
const DASH = "(?:\\d+(?:\\.\\d+)?|\\.\\d+)(?:[eE][+-]?\\d+)?(?:px)?";
const DASHES = whole(`${DASH}(?:(?:${S}*,${S}*|${S}+)${DASH})*`);
const TYPEFACES = /^(?:[\w ,.:\t\r\n\f-]|'[\w ,.:-]*'|"[\w ,.:-]*")+$/;
const NONE = whole("none");

const words = (list: string) => list.trim().split(/\s+/);

/** What a class in a style sheet may set. None of it but `opacity` and a
 *  gradient costs time. */
const SHEET_PROPERTIES: Readonly<Record<string, RegExp>> = {
  fill: COLOUR,
  stroke: COLOUR,
  "stroke-width": LENGTH,
  "stroke-linecap": WORDS,
  "stroke-linejoin": WORDS,
  "stroke-miterlimit": LENGTH,
  opacity: LENGTH,
  "fill-opacity": LENGTH,
  "stroke-opacity": LENGTH,
  "fill-rule": WORDS,
  "clip-rule": WORDS,
  "stop-color": COLOUR,
  "stop-opacity": LENGTH,
};

/** What an element may set for itself, by attribute or in its own `style`. */
const PROPERTIES: Readonly<Record<string, RegExp>> = {
  ...SHEET_PROPERTIES,
  color: COLOUR,
  "solid-color": COLOUR,
  "text-decoration-color": COLOUR,
  "solid-opacity": LENGTH,
  "stroke-dashoffset": LENGTH,
  // These would cost time, and programs write them out when they are off.
  filter: NONE,
  marker: NONE,
  "marker-start": NONE,
  "marker-mid": NONE,
  "marker-end": NONE,
  "-inkscape-stroke": NONE,
  "mix-blend-mode": whole("normal"),
  isolation: whole("auto"),
  "font-family": TYPEFACES,
  "-inkscape-font-specification": TYPEFACES,
  ...Object.fromEntries(
    words(`
      vector-effect paint-order shape-rendering text-rendering
      image-rendering color-rendering color-interpolation
      color-interpolation-filters display visibility overflow
      enable-background font-size font-weight font-style font-variant
      font-variant-alternates font-variant-caps font-variant-ligatures
      font-variant-numeric font-variant-position font-feature-settings
      font-stretch letter-spacing word-spacing line-height text-anchor
      text-align text-indent text-transform text-decoration
      text-decoration-line text-decoration-style
      text-orientation white-space direction block-progression
      shape-padding dominant-baseline alignment-baseline baseline-shift
      writing-mode
    `).map((name) => [name, WORDS])
  ),
};

/** A property whose value is longer than this is not one that a program wrote. */
const LONGEST_VALUE = 1000;

/** The other attributes: none of them can name anything or hold a function. */
const PLAIN = /^[\w\s.,:%+#-]*$/;
const ATTRIBUTES: Readonly<Record<string, RegExp>> = {
  transform: /^[\w\s.,+()-]*$/,
  gradientTransform: /^[\w\s.,+()-]*$/,
  // Free text, and a class that no rule names.
  id: /^/,
  class: /^/,
  ...Object.fromEntries(
    words(`
      viewBox version baseProfile preserveAspectRatio width height x y
      x1 y1 x2 y2 cx cy r rx ry fx fy fr dx dy rotate d points
      pathLength textLength lengthAdjust offset gradientUnits spreadMethod clipPathUnits
      maskUnits maskContentUnits role focusable
    `).map((name) => [name, PLAIN])
  ),
};

/** A property and its value, as they stand in the file. */
type Declaration = [name: string, value: string];

/** `a: b; c: d` in pieces. Only signs of ASCII: other spaces than CSS knows
 *  would be read as part of a name. */
function declarations(css: string): Declaration[] {
  if (!/^[\x20-\x7e\t\r\n\f]*$/.test(css))
    throw new SvgNotShown("its style holds other signs than ASCII");
  return css.split(";").flatMap((one): Declaration[] => {
    if (one.trim() === "") return [];
    const at = one.indexOf(":");
    return [[one.slice(0, Math.max(at, 0)).trim(), one.slice(at + 1)]];
  });
}

const SHEET_SIGNS = /^[\w \t\r\n\f.,:;#%(){}+-]*$/;
const CLASSES = whole(`\\.[a-zA-Z_][\\w-]*(?:${S}*,${S}*\\.[a-zA-Z_][\\w-]*)*`);

/** What the rules of one style sheet set. The whole text has to fit. */
function readSheet(css: string): Declaration[] {
  const rules = css.split("}");
  if (!SHEET_SIGNS.test(css) || !/^[ \t\r\n\f]*$/.test(rules.pop() ?? ""))
    throw new SvgNotShown("its style sheet holds more than plain rules");
  return rules.flatMap((rule) => {
    const [selector = "", body, more] = rule.split("{");
    if (body === undefined || more !== undefined || !CLASSES.test(selector))
      throw new SvgNotShown("its style sheet names more than classes");
    return declarations(body);
  });
}

// ---------------------------------------------------------------------------
// Scripts, handlers and outside addresses
// ---------------------------------------------------------------------------

const RUNS: ReadonlySet<string> = new Set([
  "script",
  "iframe",
  "object",
  "embed",
]);
/** The attributes that are an address by themselves ... */
const ADDRESSES: ReadonlySet<string> = new Set([
  "href",
  "src",
  "srcset",
  "action",
  "formaction",
  "poster",
  "base",
]);
/** ... and those that may hold one, as `url(...)` or as what an animation sets.
 *  A name or a label may hold the same words and means nothing by them. */
const MAY_ADDRESS: ReadonlySet<string> = new Set([
  "style",
  "fill",
  "stroke",
  "filter",
  "mask",
  "clip-path",
  "marker",
  "marker-start",
  "marker-mid",
  "marker-end",
  "cursor",
  "to",
  "from",
  "values",
]);
/** What the file brings along itself is not outside. */
const isOutside = (address: string) => !/^\s*(?:$|#|data:)/i.test(address);

/** Whether style text asks for anything from elsewhere. */
function asksOutside(css: string): boolean {
  return Array.from(
    css
      .replace(/\/\*[\s\S]*?(?:\*\/|$)/g, " ")
      .matchAll(/(?:url\(|@import(?!\s*url\())\s*["']?([^"')]*)/gi)
  ).some(([, address]) => isOutside(address ?? ""));
}

function refuseUnsafe(doc: Document, elements: readonly Element[]): void {
  for (const el of elements) {
    if (![null, SVG_NS, XHTML_NS].includes(el.namespaceURI)) continue;
    if (RUNS.has(el.localName.toLowerCase()))
      throw new SvgUnsafe(`<${el.nodeName}> runs something`);
    for (const { localName, namespaceURI, value } of Array.from(
      el.attributes
    )) {
      if (![null, XLINK_NS, XML_NS].includes(namespaceURI)) continue;
      const name = localName.toLowerCase();
      if (namespaceURI === null && name.startsWith("on"))
        throw new SvgUnsafe(`<${el.nodeName} ${name}> runs something`);
      if (
        ADDRESSES.has(name)
          ? isOutside(value)
          : MAY_ADDRESS.has(name) &&
            (asksOutside(value) ||
              /(?:^|;)javascript:/i.test(value.replace(/[\u0000- ]+/g, "")))
      )
        throw new SvgUnsafe(`<${el.nodeName} ${name}> names an address`);
    }
    if (el.localName === "style" && asksOutside(el.textContent ?? ""))
      throw new SvgUnsafe("its style sheet names an address");
  }
  for (const node of Array.from(doc.childNodes)) {
    if (node.nodeName !== "xml-stylesheet") continue;
    const address = /\shref\s*=\s*["']([^"']*)/.exec(` ${node.nodeValue}`)?.[1];
    if (isOutside(address ?? ""))
      throw new SvgUnsafe("it names a style sheet from elsewhere");
  }
}

// ---------------------------------------------------------------------------
// How long an outline is at most, for its dashes
// ---------------------------------------------------------------------------

const ARGUMENTS: Readonly<Record<string, number>> = {
  M: 2,
  L: 2,
  H: 1,
  V: 1,
  C: 6,
  S: 4,
  Q: 4,
  T: 2,
};
const numbersIn = (text: string) =>
  Array.from(text.matchAll(new RegExp(N, "g")), ([n]) => Number(n));

/** The seven values of each arc. Its two flags may stand without a space: `a5 5
 *  0 0110 10`. */
function arcsIn(text: string): number[][] {
  const number = new RegExp(`[\\s,]*(${N})`, "y");
  const flag = /[\s,]*([01])/y;
  const arcs: number[][] = [];
  for (let at = 0, values: number[] = []; ; ) {
    const next = values.length === 3 || values.length === 4 ? flag : number;
    next.lastIndex = at;
    const found = next.exec(text);
    if (!found) return arcs;
    at = next.lastIndex;
    values.push(Number(found[1]));
    if (values.length < 7) continue;
    arcs.push(values);
    values = [];
  }
}

/** The length of a path: a straight part exactly, a curve as far as its
 *  control points, and an arc as its whole ellipse. */
export function pathLength(d: string): number {
  let [x, y, startX, startY] = [0, 0, 0, 0];
  /** The control point that a smooth curve starts with. */
  let [smoothX, smoothY] = [0, 0];
  let length = 0;
  const to = (toX: number, toY: number) => {
    length += Math.hypot(toX - x, toY - y);
    [x, y] = [toX, toY];
  };
  for (const [, letter = "", rest = ""] of d.matchAll(
    /([MLHVCSQTAZ])([^MLHVCSQTAZ]*)/gi
  )) {
    const command = letter.toUpperCase();
    const relative = letter !== command;
    if (command === "Z") {
      to(startX, startY);
    } else if (command === "A") {
      for (const [rx = 0, ry = 0, , , , endX = 0, endY = 0] of arcsIn(rest)) {
        const radii = [Math.abs(rx), Math.abs(ry)];
        const [fromX, fromY] = relative ? [x, y] : [0, 0];
        const before = length;
        to(fromX + endX, fromY + endY);
        const straight = length - before;
        if (Math.min(...radii) === 0) continue;
        // A browser widens an ellipse that does not reach from end to end.
        const widened = Math.max(1, straight / 2 / Math.min(...radii));
        length = before + 2 * Math.PI * Math.max(...radii) * widened;
      }
    } else {
      const many = ARGUMENTS[command] ?? 2;
      const numbers = numbersIn(rest);
      for (let at = 0; at + many <= numbers.length; at += many) {
        const [fromX, fromY] = relative ? [x, y] : [0, 0];
        const points = numbers.slice(at, at + many);
        if (command === "H") to(fromX + (points[0] ?? 0), y);
        else if (command === "V") to(x, fromY + (points[0] ?? 0));
        else if (command === "M" && at === 0) {
          [x, y] = [fromX + (points[0] ?? 0), fromY + (points[1] ?? 0)];
          [startX, startY] = [x, y];
        } else {
          if (command === "S" || command === "T") to(smoothX, smoothY);
          for (let i = 0; i < many; i += 2) {
            const [beforeX, beforeY] = [x, y];
            to(fromX + (points[i] ?? 0), fromY + (points[i + 1] ?? 0));
            if (command !== "T" && i === many - 2)
              [smoothX, smoothY] = [2 * x - beforeX, 2 * y - beforeY];
            else if (command === "T")
              [smoothX, smoothY] = [2 * x - smoothX, 2 * y - smoothY];
          }
        }
        if (!"CSQT".includes(command)) [smoothX, smoothY] = [x, y];
      }
    }
    if (!"CSQT".includes(command)) [smoothX, smoothY] = [x, y];
  }
  return length;
}

const PLAIN_NUMBER = whole(`(${N})(?:px)?`);

/** The length of an outline at most, and no number where it is measured in
 *  anything else. */
function outlineLength(el: Element): number {
  const number = (name: string) => {
    const value = el.getAttribute(name);
    if (value === null) return 0;
    return Math.abs(Number(PLAIN_NUMBER.exec(value)?.[1]));
  };
  const points = () => `M${el.getAttribute("points") ?? ""}`;
  switch (el.localName) {
    case "path":
      return pathLength(el.getAttribute("d") ?? "");
    case "polyline":
      return pathLength(points());
    case "polygon":
      return pathLength(`${points()}Z`);
    case "circle":
      return 2 * Math.PI * number("r");
    case "ellipse":
      return 2 * Math.PI * Math.max(number("rx"), number("ry"));
    case "rect":
      return 2 * (number("width") + number("height"));
    default:
      return number("x1") + number("x2") + number("y1") + number("y2");
  }
}

// ---------------------------------------------------------------------------
// The form, and what it draws
// ---------------------------------------------------------------------------

/** An element as it is drawn: what it has from the groups it stands in. */
interface Setting {
  depth: number;
  /** Dashes for each unit of length, the finest that may be in force. */
  dashes: number;
  gradient: boolean;
  /** The mask or clip path it stands in. */
  holder: Element | null;
}

interface Cost {
  shapes: number;
  dashes: number;
}

const add = (sum: Cost, more: Cost | undefined) => {
  sum.shapes += more?.shapes ?? 0;
  sum.dashes += more?.dashes ?? 0;
};

/** Every element that is drawn or may be named, in the order of the text. */
function drawn(all: readonly Element[]): Element[] {
  const skipped = new Set<Element | null>();
  return all.filter((el) => {
    if (!skipped.has(el.parentElement) && !NOTES.has(el.namespaceURI))
      return true;
    // A style sheet and an animation work wherever they stand.
    if (el.namespaceURI === SVG_NS || el.namespaceURI === XHTML_NS)
      throw new SvgNotShown(`<${el.nodeName}> stands in a program's notes`);
    skipped.add(el);
    return false;
  });
}

/** The paint properties an element sets for itself; refuses any other attribute
 *  that is not known to be harmless. */
function propertiesOf(el: Element): Declaration[] {
  const found: Declaration[] = [];
  for (const attr of Array.from(el.attributes)) {
    const { name, namespaceURI, value } = attr;
    if (
      namespaceURI === XMLNS_NS ||
      namespaceURI === XLINK_NS ||
      (namespaceURI !== null && NOTES.has(namespaceURI)) ||
      (namespaceURI === XML_NS && /^(?:space|lang)$/.test(attr.localName))
    )
      continue;
    if (name === "style") found.push(...declarations(value));
    else if (Object.hasOwn(PROPERTIES, name) || name === "stroke-dasharray")
      found.push([name, value]);
    else if (
      // Read below, or a note that no browser draws.
      !/^(?:href|mask|clip-path)$|^(?:data|aria)-[\w-]+$/.test(name) &&
      !(name === "type" && el.localName === "style") &&
      !(Object.hasOwn(ATTRIBUTES, name) && ATTRIBUTES[name]?.test(value))
    )
      throw new SvgNotShown(
        `${name}="${value.slice(0, 40)}" is not known here`
      );
  }
  return found;
}

/** Dashes for each unit of length: without end where the list has no length. */
function dashesIn(list: string): number {
  if (NONE.test(list)) return 0;
  if (!DASHES.test(list))
    throw new SvgNotShown("its dashes are not plain numbers");
  const lengths = numbersIn(list);
  return lengths.length / 2 / lengths.reduce((a, b) => a + b, 0);
}

/** What an element sets for itself. */
interface Own {
  gradient: boolean;
  seeThrough: boolean;
  /** Dashes for each unit of length, 0 for `none`, null where it says nothing. */
  dashes: number | null;
}

/** The form, read off the file. */
class Drawing {
  private readonly byId: ReadonlyMap<string | null, Element>;
  private readonly own = new Map<Element, Own>();
  /** What the rules of the style sheets set. Which element has such a class is
   *  not looked up, so it counts for every element. */
  private readonly sheet: Own;
  /** A unit of length is not as long as it says somewhere. */
  private rescaled = false;

  constructor(private readonly elements: readonly Element[]) {
    this.byId = new Map(elements.map((el) => [el.getAttribute("id"), el]));
    for (const el of elements) {
      if (
        el.namespaceURI !== SVG_NS ||
        (!ELEMENTS.has(el.localName) && el !== elements[0])
      )
        throw new SvgNotShown(`<${el.nodeName}> is not known here`);
      const properties = propertiesOf(el);
      this.own.set(el, this.read(properties, PROPERTIES));
      this.rescaled ||=
        el.hasAttribute("pathLength") ||
        properties.some(
          ([name, v]) => name === "vector-effect" && !NONE.test(v)
        );
    }
    this.sheet = this.read(
      elements.flatMap((el) =>
        el.localName === "style" ? readSheet(el.textContent ?? "") : []
      ),
      SHEET_PROPERTIES
    );
  }

  /** The part of the file that a reference names. */
  private named(id: string | undefined, kinds: ReadonlySet<string>): Element {
    const part = id === undefined ? undefined : this.byId.get(id);
    if (!part || !kinds.has(part.localName))
      throw new SvgNotShown(`#${id} is not what it is used for`);
    return part;
  }

  /** What `properties` set; refuses any that is not in `known`. */
  private read(
    properties: readonly Declaration[],
    known: Readonly<Record<string, RegExp>>
  ): Own {
    const own: Own = { gradient: false, seeThrough: false, dashes: null };
    for (const [name, value] of properties) {
      if (value.length > LONGEST_VALUE)
        throw new SvgNotShown(`${name} is longer than any program writes it`);
      if (name === "stroke-dasharray" && known === PROPERTIES) {
        own.dashes = Math.max(own.dashes ?? 0, dashesIn(value));
        continue;
      }
      const server =
        name === "fill" || name === "stroke" ? PAINT_SERVER.exec(value) : null;
      if (server) {
        this.named(server[2], GRADIENTS);
        own.gradient = true;
      } else if (!Object.hasOwn(known, name) || !known[name]?.test(value)) {
        throw new SvgNotShown(`${name}:${value} is not known here`);
      }
      own.seeThrough ||=
        name === "opacity" && !/^\s*(?:1|100%)\s*$/.test(value);
    }
    return own;
  }

  private settingOf(el: Element, above: Setting | undefined): Setting {
    const own = this.own.get(el);
    return {
      depth: (above?.depth ?? 0) + 1,
      // A finer one from above counts on, in case a browser reads this one
      // in another way. Only the word for none ends it.
      dashes:
        own?.dashes === 0 ? 0 : Math.max(above?.dashes ?? 0, own?.dashes ?? 0),
      gradient: this.sheet.gradient || !!above?.gradient || !!own?.gradient,
      holder: HOLDERS.has(el.localName) ? el : (above?.holder ?? null),
    };
  }

  private costOf(el: Element, { dashes, gradient }: Setting): Cost {
    let chars = 0;
    for (const attr of Array.from(el.attributes)) chars += attr.value.length;
    const isText = TEXT.has(el.localName);
    const isOutline = OUTLINES.has(el.localName);
    if (dashes > 0 && isText) throw new SvgNotShown("its text is dashed");
    let painted = isOutline ? 1 : 0;
    if (isText)
      for (const node of Array.from(el.childNodes))
        painted += (node.nodeValue?.length ?? 0) * LETTER_SHAPES;
    const seeThrough = this.sheet.seeThrough || this.own.get(el)?.seeThrough;
    return {
      shapes:
        1 +
        shapesIn(chars) +
        painted * (gradient ? GRADIENT_SHAPES : 1) +
        (seeThrough ? SEE_THROUGH_SHAPES : 0),
      dashes: dashes > 0 && isOutline ? outlineLength(el) * dashes : 0,
    };
  }

  /** What `el` draws from elsewhere in the file, in its own place. */
  private again(el: Element, setting: Setting): Cost | undefined {
    const link = el.getAttribute("href") ?? el.getAttributeNS(XLINK_NS, "href");
    if (link === null) return undefined;
    const id = /^#([^\s%]+)$/.exec(link)?.[1];
    if (GRADIENTS.has(el.localName)) {
      const other = this.named(id, GRADIENTS);
      if (other.hasAttribute("href") || other.hasAttributeNS(XLINK_NS, "href"))
        throw new SvgNotShown("its gradients build on each other");
    }
    if (el.localName !== "use") return undefined;
    const shape = this.named(id, OUTLINES);
    if (shape.hasAttribute("mask") || shape.hasAttribute("clip-path"))
      throw new SvgNotShown("it draws a masked shape again");
    return this.costOf(shape, this.settingOf(shape, setting));
  }

  /** The masks and clip paths of `el`. */
  private masksOf(el: Element, setting: Setting): Element[] {
    return (
      [
        ["mask", "mask"],
        ["clip-path", "clipPath"],
      ] as const
    ).flatMap(([name, kind]) => {
      const value = el.getAttribute(name);
      if (value === null || NONE.test(value)) return [];
      if (setting.holder)
        throw new SvgNotShown("a mask or clip path has one itself");
      return [this.named(PART.exec(value)?.[2], new Set([kind]))];
    });
  }

  /** Refuses a drawing that would take too long. */
  limit(): void {
    const settings = new Map<Element | null, Setting>();
    const held = new Map<Element, Cost>();
    const masks: Element[] = [];
    const total: Cost = { shapes: 0, dashes: 0 };
    const count = (cost: Cost | undefined) => {
      add(total, cost);
      if (total.shapes > DECLARED_MAX_SHAPES)
        throw new SvgNotShown(
          `it draws more than ${DECLARED_MAX_SHAPES} shapes`
        );
      // Written so that what is no number is refused as well.
      if (!(total.dashes <= DECLARED_MAX_DASHES))
        throw new SvgNotShown(
          `it draws more than ${DECLARED_MAX_DASHES} dashes`
        );
    };
    for (const el of this.elements) {
      const setting = this.settingOf(el, settings.get(el.parentElement));
      settings.set(el, setting);
      if (setting.depth > DECLARED_MAX_DEPTH)
        throw new SvgNotShown(`it is more than ${DECLARED_MAX_DEPTH} deep`);
      masks.push(...this.masksOf(el, setting));
      const cost = this.costOf(el, setting);
      add(cost, this.again(el, setting));
      // At once: a shape that is named very often would be measured as often.
      count(cost);
      if (!setting.holder) continue;
      const inside = held.get(setting.holder) ?? { shapes: 0, dashes: 0 };
      add(inside, cost);
      held.set(setting.holder, inside);
    }
    if (masks.length > DECLARED_MAX_MASKED)
      throw new SvgNotShown(`it masks more than ${DECLARED_MAX_MASKED} parts`);
    for (const mask of masks) count(held.get(mask));
    if (total.dashes > 0 && this.rescaled)
      throw new SvgNotShown("its dashes are not as long as they say");
  }
}

/** Throws {@link SvgUnsafe} or {@link SvgNotShown} unless the file is of the
 *  form above. */
export function checkDeclaredSvg(text: string, parse: XmlParse): void {
  if (text.length > DECLARED_MAX_CHARS)
    throw new SvgNotShown(`it has more than ${DECLARED_MAX_CHARS} characters`);
  // Read without its document type to see what it holds, and refused anyway.
  const plain = text.replace(/<!DOCTYPE[^[\]<>]*>/i, "");
  if (/<!(?:DOCTYPE|ENTITY)/i.test(plain))
    throw new SvgNotShown("it has a document type of its own");
  const doc = parse(plain);
  if (doc.getElementsByTagName("parsererror").length > 0)
    throw new SvgNotShown("it is not well-formed");
  const all = Array.from(doc.getElementsByTagName("*"));
  refuseUnsafe(doc, all);
  if (plain !== text) throw new SvgNotShown("it has a document type");
  if (Array.from(doc.childNodes).some((node) => node.nodeType === 7))
    throw new SvgNotShown("it holds an instruction");
  const root = doc.documentElement;
  if (root.namespaceURI !== SVG_NS || root.localName !== "svg")
    throw new SvgNotShown("it is not a drawing");

  const ids = new Set<string>();
  for (const el of all) {
    const id = el.getAttribute("id");
    if (id === null) continue;
    if (ids.has(id)) throw new SvgNotShown(`two parts have the name ${id}`);
    ids.add(id);
  }
  new Drawing(drawn(all)).limit();
}
