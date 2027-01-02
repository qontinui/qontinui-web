"use client";

/** One video of a product. Nothing of it is loaded before the reader asks. */

import { useEffect, useState } from "react";
import { Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useStyleFile } from "../../_hooks/useStyleFile";
import { fileTitle, mayRetry } from "../../_lib/style";
import type { StyleMedia } from "../../_lib/style-api";
import { NotShown } from "./StylePicture";

export function StyleVideo({
  appId,
  media,
  className,
}: {
  appId: string;
  media: StyleMedia;
  className?: string;
}) {
  const [asked, setAsked] = useState(false);
  const playable = media.type === "video";
  const loaded = useStyleFile(appId, media.sha256, asked && playable);
  const blob = loaded.state === "ready" ? loaded.blob : null;
  const isVideo = !!blob?.type.startsWith("video/");
  const [src, setSrc] = useState<string | null>(null);
  const [refused, setRefused] = useState<Blob | null>(null);

  useEffect(() => {
    if (!blob || !isVideo) return;
    const url = URL.createObjectURL(blob);
    setSrc(url);
    return () => {
      setSrc(null);
      URL.revokeObjectURL(url);
    };
  }, [blob, isVideo]);

  const reason = !playable
    ? "no_viewer"
    : loaded.state === "failed"
      ? loaded.reason
      : blob && !isVideo
        ? "not_media"
        : blob && refused === blob
          ? "no_playback"
          : undefined;

  return (
    <div
      className={`flex items-center justify-center overflow-hidden rounded-md border border-border bg-muted/40 ${className ?? ""}`}
    >
      {src && reason === undefined ? (
        // The team's own file; the repository records no captions for it.
        <video
          src={src}
          controls
          autoPlay
          aria-label={media.alt ?? fileTitle(media)}
          className="max-h-full max-w-full"
          onError={() => setRefused(blob)}
        />
      ) : reason !== undefined ? (
        <div className="px-3 py-2 text-center">
          <NotShown
            what="This video"
            reason={reason}
            retry={mayRetry(reason) ? loaded.retry : undefined}
          />
        </div>
      ) : asked ? (
        <p className="text-xs text-muted-foreground" role="status">
          This video is still loading.
        </p>
      ) : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setAsked(true)}
          aria-label={`Play ${fileTitle(media)}`}
        >
          <Play className="mr-1.5 size-4" aria-hidden />
          Play
        </Button>
      )}
    </div>
  );
}
