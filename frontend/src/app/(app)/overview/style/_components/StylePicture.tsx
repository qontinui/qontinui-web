"use client";

/** One picture of a product, loaded when it comes near the screen. */

import { useEffect, useRef, useState, type ReactNode } from "react";
import { ImageOff } from "lucide-react";
import { useIntersectionObserver } from "@/hooks/useIntersectionObserver";
import { cn } from "@/lib/utils";
import { useStyleFile } from "../../_hooks/useStyleFile";
import { mayRetry, notShown } from "../../_lib/style";
import {
  canShow,
  needsDarkGround,
  pictureAddress,
  type PictureAddress,
} from "../../_lib/style-picture";

/** True once the element has come near the screen. */
export function useNearScreen<E extends Element>() {
  const ref = useRef<E>(null);
  const near = useIntersectionObserver(ref as React.RefObject<Element>, {
    threshold: 0,
    rootMargin: "200px",
  });
  return [ref, near] as const;
}

/** Why a file is not shown, and a way to ask again where that can help. */
export function NotShown({
  what,
  reason,
  retry,
}: {
  /** "This picture", "This video", "The sample". */
  what: string;
  reason: string | null;
  retry?: () => void;
}) {
  return (
    <p className="text-xs leading-relaxed text-muted-foreground">
      {notShown(what, reason)}
      {retry && (
        <>
          {" "}
          <button
            type="button"
            onClick={retry}
            // Above the address of a whole row, where it stands in one.
            className="relative z-10 rounded-sm text-foreground underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            Try again
          </button>
        </>
      )}
    </p>
  );
}

export function StylePicture({
  appId,
  file,
  alt,
  className,
  beside,
  onRefused,
}: {
  appId: string;
  file: { sha256: string; content_type?: string | null };
  alt: string;
  className?: string;
  /** For a box too small for a sentence: what stands beside it, with the
   *  sentence when the picture is late or cannot be shown. */
  beside?: (sentence: ReactNode) => ReactNode;
  /** Told why the picture cannot be shown, or null. */
  onRefused?: (reason: string | null) => void;
}) {
  const [ref, near] = useNearScreen<HTMLDivElement>();
  const showable = !file.content_type || canShow(file.content_type);
  const loaded = useStyleFile(appId, file.sha256, near && showable);
  const blob = loaded.state === "ready" ? loaded.blob : null;
  const [picture, setPicture] = useState<{
    blob: Blob;
    address: PictureAddress;
  }>();
  const [dark, setDark] = useState(false);

  useEffect(() => {
    if (!blob) return;
    let address: PictureAddress | undefined;
    let gone = false;
    void pictureAddress(blob).then((made) => {
      address = made;
      if (gone && "release" in made) made.release();
      else if (!gone) setPicture({ blob, address: made });
    });
    return () => {
      gone = true;
      if (address && "release" in address) address.release();
    };
  }, [blob]);

  const address = picture?.blob === blob ? picture?.address : undefined;
  const reason = !showable
    ? "no_viewer"
    : loaded.state === "failed"
      ? loaded.reason
      : address && "reason" in address
        ? address.reason
        : undefined;

  useEffect(() => onRefused?.(reason ?? null), [onRefused, reason]);

  const message =
    reason !== undefined ? (
      <NotShown
        what="This picture"
        reason={reason}
        retry={mayRetry(reason) ? loaded.retry : undefined}
      />
    ) : !address ? (
      <p className="text-xs text-muted-foreground">
        This picture is still loading.
      </p>
    ) : null;

  const late = loaded.state === "loading" && loaded.late;
  const said = reason !== undefined || late;

  const box = (
    <div
      ref={ref}
      className={cn(
        "flex shrink-0 items-center justify-center overflow-hidden rounded-md border border-border",
        address && "src" in address
          ? dark
            ? "bg-black"
            : "bg-white"
          : "bg-muted/40",
        className
      )}
    >
      {address && "src" in address ? (
        // eslint-disable-next-line @next/next/no-img-element -- bytes fetched with the reader's credential, which next/image cannot load
        <img
          src={address.src}
          alt={alt}
          className="max-h-full max-w-full object-contain"
          onLoad={(e) => setDark(needsDarkGround(e.currentTarget))}
          onError={() =>
            blob && setPicture({ blob, address: { reason: "not_media" } })
          }
        />
      ) : beside ? (
        reason !== undefined ? (
          <ImageOff className="size-4 text-muted-foreground" aria-hidden />
        ) : (
          !said && <span className="sr-only">{message}</span>
        )
      ) : (
        <div className="px-3 py-2 text-center">{message}</div>
      )}
    </div>
  );
  if (!beside) return box;
  return (
    <>
      {box}
      {beside(said ? message : null)}
    </>
  );
}
