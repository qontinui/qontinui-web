/**
 * How a file of somebody's repository becomes something `<img>` may show.
 *
 * A raster picture is shown from an object URL. An SVG never is: opened in its
 * own tab, an object URL runs as a page of this site. So an SVG is checked and
 * then shown from a `data:` address, which runs nothing and belongs to no site.
 */

import { SvgUnsafe, checkDeclaredSvg } from "@/lib/image-slots/svg-declared";
import { UNCHECKED, UNSAFE } from "./style";

const SVG = "image/svg+xml";
/** What browsers draw, of the kinds a product may declare. */
const RASTER: ReadonlySet<string> = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/avif",
  "image/gif",
  "image/x-icon",
]);

export function canShow(contentType: string): boolean {
  return contentType === SVG || RASTER.has(contentType);
}

export type PictureAddress =
  | { src: string; release: () => void }
  /** A word for `notShown`. */
  | { reason: string };

const typeOf = (blob: Blob) =>
  (blob.type.split(";")[0] ?? "").trim().toLowerCase();

/** Why a drawing is not shown, as a word for `notShown`. */
function refusalOf(text: string): string | null {
  try {
    checkDeclaredSvg(text, (xml) => new DOMParser().parseFromString(xml, SVG));
    return null;
  } catch (refused) {
    return refused instanceof SvgUnsafe ? UNSAFE : UNCHECKED;
  }
}

/** Why the page would not show a file it is about to hand on, when that file is
 *  a drawing. */
export async function drawingRefusal(blob: Blob): Promise<string | null> {
  return typeOf(blob) === SVG ? refusalOf(await blob.text()) : null;
}

export async function pictureAddress(blob: Blob): Promise<PictureAddress> {
  const type = typeOf(blob);
  if (type === SVG) {
    const text = await blob.text();
    const reason = refusalOf(text);
    if (reason) return { reason };
    // The very text that was checked, whatever encoding it claims for itself.
    return {
      src: `data:${SVG};charset=utf-8,${encodeURIComponent(text)}`,
      release: () => {},
    };
  }
  if (!RASTER.has(type)) return { reason: "no_viewer" };
  const src = URL.createObjectURL(blob);
  return { src, release: () => URL.revokeObjectURL(src) };
}

/** Whether a picture with see-through parts is mostly light, and so would
 *  vanish on a light ground. */
export function needsDarkGround(image: HTMLImageElement): boolean {
  const size = 24;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const context = canvas.getContext("2d");
  if (!context) return false;
  try {
    context.drawImage(image, 0, 0, size, size);
    const { data } = context.getImageData(0, 0, size, size);
    let drawn = 0;
    let light = 0;
    for (let i = 0; i < data.length; i += 4) {
      const [r = 0, g = 0, b = 0, alpha = 0] = data.subarray(i, i + 4);
      drawn += alpha;
      light += (alpha * (0.2126 * r + 0.7152 * g + 0.0722 * b)) / 255;
    }
    const covered = drawn / (255 * size * size);
    return covered > 0 && covered < 0.98 && light / drawn > 0.6;
  } catch {
    return false;
  }
}
