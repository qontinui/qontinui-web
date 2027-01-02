"use client";

import { LoadFailure } from "@/components/overview/LoadFailure";
import { refusalSentence } from "../../_lib/style";

/** Why there is nothing to show: the state's own sentence, or the Overview's
 *  usual words for a failure that has nothing to do with style. */
export function StyleFailure({
  error,
  of,
  what,
  uiBridgeId,
}: {
  error: Error;
  of: "list" | "product";
  /** "the products' style". */
  what: string;
  uiBridgeId: string;
}) {
  const sentence = refusalSentence(error, of);
  if (!sentence)
    return (
      <LoadFailure
        what={what}
        message={error.message}
        uiBridgeId={uiBridgeId}
      />
    );
  return (
    <p
      role="status"
      className="text-[15px] leading-relaxed text-foreground"
      data-ui-bridge-id={uiBridgeId}
    >
      {sentence}
    </p>
  );
}
