"use client";

/**
 * A line set in a product's own typeface, and only ever in that one: it is
 * drawn from the font file the product declares, or from this site's copy of
 * the same typeface from the same provider, once that has loaded. Any other
 * typeface gets a sentence, never a substitute.
 */

import { useEffect, useState } from "react";
import { useStyleFile } from "../../_hooks/useStyleFile";
import { NO_SAMPLE, mayRetry, type TypefaceSource } from "../../_lib/style";
import type { StyleMedia } from "../../_lib/style-api";
import { NotShown, useNearScreen } from "./StylePicture";

const SAMPLE = "The quick brown fox jumps over the lazy dog 0123456789";

/** `text` without the signs the typeface does not have: a browser would take
 *  those from another one. A sign the typeface has is as wide whatever stands
 *  behind it. */
function signsOf(family: string, text: string): string {
  const context = document.createElement("canvas").getContext("2d");
  if (!context) return text;
  const width = (sign: string, behind: string) => {
    context.font = `40px "${family}", ${behind}`;
    return context.measureText(sign).width;
  };
  return [...text]
    .filter((sign) => width(sign, "serif") === width(sign, "monospace"))
    .join("")
    .trim();
}

function Sample({ family, text }: { family: string; text: string }) {
  return (
    <p
      // Small enough for one line in half a page: every typeface has to stand on
      // the first screen.
      className="text-base leading-snug text-foreground"
      style={{ fontFamily: `"${family}"` }}
    >
      {text}
    </p>
  );
}

const Sentence = ({ children }: { children: string }) => (
  <p className="text-sm text-muted-foreground">{children}</p>
);

const LOADING = "The sample is still loading.";

/** A sample in this site's own copy. `next/font` names a typeface's faces by
 *  the typeface, so the page holds such a face or the sample is not shown. */
function SiteSample({ family }: { family: string }) {
  const [text, setText] = useState<string | null>();
  useEffect(() => {
    let gone = false;
    const load = async () => {
      let signs: string | null = null;
      try {
        // Without a fallback in the name, only this typeface can answer.
        const faces = await document.fonts.load(`20px "${family}"`, SAMPLE);
        const own = faces.filter(
          (f) => f.family.replace(/["']/g, "") === family
        );
        if (own.length > 0 && own.every((f) => f.status === "loaded"))
          signs = signsOf(family, SAMPLE) || null;
      } catch {
        // The face could not be loaded: there is no sample.
      }
      if (!gone) setText(signs);
    };
    void load();
    return () => {
      gone = true;
    };
  }, [family]);
  if (text === undefined) return <Sentence>{LOADING}</Sentence>;
  if (text === null) return <Sentence>{NO_SAMPLE}</Sentence>;
  return <Sample family={family} text={text} />;
}

function FileSample({ appId, file }: { appId: string; file: StyleMedia }) {
  const [ref, near] = useNearScreen<HTMLDivElement>();
  const loaded = useStyleFile(appId, file.sha256, near);
  const blob = loaded.state === "ready" ? loaded.blob : null;
  const family = `style-sample-${file.sha256.slice(0, 16)}`;
  const [sample, setSample] = useState<
    { blob: Blob } & ({ text: string } | { reason: string })
  >();

  useEffect(() => {
    if (!blob) return;
    let gone = false;
    let face: FontFace | undefined;
    const load = async () => {
      try {
        face = await new FontFace(family, await blob.arrayBuffer()).load();
        if (gone) return;
        document.fonts.add(face);
        // A typeface of icons or of another script has none of these letters.
        const text = signsOf(family, SAMPLE);
        setSample(text ? { blob, text } : { blob, reason: "no_letters" });
      } catch {
        if (!gone) setSample({ blob, reason: "not_media" });
      }
    };
    void load();
    return () => {
      gone = true;
      if (face) document.fonts.delete(face);
    };
  }, [blob, family]);

  const shown = sample?.blob === blob ? sample : undefined;
  const reason =
    loaded.state === "failed"
      ? loaded.reason
      : shown && "reason" in shown
        ? shown.reason
        : undefined;
  return (
    <div ref={ref}>
      {reason !== undefined ? (
        <NotShown
          what="The sample"
          reason={reason}
          retry={mayRetry(reason) ? loaded.retry : undefined}
        />
      ) : shown && "text" in shown ? (
        <Sample family={family} text={shown.text} />
      ) : (
        <Sentence>{LOADING}</Sentence>
      )}
    </div>
  );
}

export function TypefaceSample({
  appId,
  source,
}: {
  appId: string;
  source: TypefaceSource;
}) {
  switch (source.from) {
    case "file":
      return <FileSample appId={appId} file={source.file} />;
    case "site":
      return <SiteSample family={source.family} />;
    case "nowhere":
      return <Sentence>{NO_SAMPLE}</Sentence>;
  }
}
