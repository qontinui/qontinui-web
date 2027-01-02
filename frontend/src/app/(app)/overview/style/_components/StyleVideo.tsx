"use client";

/** One video of a product. Nothing of it is loaded before the reader asks. */

import { useEffect, useState } from "react";
import { Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useStyleFile } from "../../_hooks/useStyleFile";
import { fileTitle } from "../../_lib/style";
import type { StyleMedia } from "../../_lib/style-api";
import { NotShown, mayRetry } from "./StylePicture";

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
  const [src, setSrc] = useState<string | null>(null);

  useEffect(() => {
    if (!blob?.type.startsWith("video/")) return;
    const url = URL.createObjectURL(blob);
    setSrc(url);
    return () => {
      setSrc(null);
      URL.revokeObjectURL(url);
    };
  }, [blob]);

  const reason = !playable
    ? "no_viewer"
    : loaded.state === "failed"
      ? loaded.reason
      : undefined;

  return (
    <div
      className={`flex items-center justify-center overflow-hidden rounded-md border border-border bg-muted/40 ${className ?? ""}`}
    >
      {src ? (
        // The team's own file; the repository records no captions for it.
        <video
          src={src}
          controls
          autoPlay
          aria-label={media.alt ?? fileTitle(media)}
          className="max-h-full max-w-full"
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
