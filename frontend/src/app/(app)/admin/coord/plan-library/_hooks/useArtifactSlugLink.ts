"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { httpClient } from "@/services/service-factory";
import type {
  WorkArtifactKind,
  WorkArtifactListResponse,
  WorkArtifactSummary,
} from "../types";

/** The list route's own maximum page; past it the answer says `truncated`. */
const MATCH_LIMIT = 200;

/**
 * What the `?slug=` in the URL resolved to.
 *
 * `not_found` and `failed` are separate states on purpose: the first is the
 * server saying no artifact you can read has this slug; the second is a read
 * that gave no usable answer, so the artifact may well exist.
 */
export type ArtifactSlugLink =
  | { state: "none" }
  | { state: "loading"; slug: string }
  | { state: "opened"; slug: string }
  | { state: "not_found"; slug: string }
  | { state: "failed"; slug: string; message: string }
  | {
      state: "ambiguous";
      slug: string;
      matches: WorkArtifactSummary[];
      /** More artifacts hold this slug than `matches` lists. */
      truncated: boolean;
    };

/**
 * Resolve a slug from the URL to the artifact to open.
 *
 * A slug is only PART of an artifact's identity — the key is
 * `(organization, kind, slug, source_repo)` — so the read goes through the
 * list route's exact `slug` filter and may return several rows. One row is
 * handed to `onResolved`; several are returned for the reader to choose from,
 * never guessed between.
 */
export function useArtifactSlugLink(
  slug: string,
  onResolved: (id: string) => void
): {
  link: ArtifactSlugLink;
  retry: () => void;
  /** A listed match's kind was corrected: say the new one. */
  relabel: (id: string, kind: WorkArtifactKind) => void;
} {
  const [link, setLink] = useState<ArtifactSlugLink>(
    slug === "" ? { state: "none" } : { state: "loading", slug }
  );
  /** Newest read wins: a late answer for a previous slug writes nothing. */
  const requestIdRef = useRef(0);
  const abandon = useCallback(() => {
    requestIdRef.current += 1;
  }, []);

  const resolve = useCallback(async () => {
    const reqId = ++requestIdRef.current;
    if (slug === "") {
      setLink({ state: "none" });
      return;
    }
    setLink({ state: "loading", slug });
    try {
      const qs = new URLSearchParams({ slug, limit: String(MATCH_LIMIT) });
      const data = await httpClient.get<WorkArtifactListResponse>(
        `/api/v1/plan-library?${qs.toString()}`
      );
      if (reqId !== requestIdRef.current) return;
      const matches = data.items;
      // A body without rows is not an answer, so it must not read as "none".
      if (!Array.isArray(matches)) {
        throw new Error("the server's answer carried no artifact list");
      }
      const [first] = matches;
      if (first === undefined) {
        setLink({ state: "not_found", slug });
      } else if (matches.length === 1) {
        setLink({ state: "opened", slug });
        onResolved(first.id);
      } else {
        setLink({
          state: "ambiguous",
          slug,
          matches,
          truncated: data.truncated === true,
        });
      }
    } catch (err) {
      if (reqId !== requestIdRef.current) return;
      setLink({
        state: "failed",
        slug,
        message: err instanceof Error ? err.message : "the read failed",
      });
    }
  }, [slug, onResolved]);

  useEffect(() => {
    void resolve();
    // Unmounted or re-pointed: whatever is still out must not open anything.
    return abandon;
  }, [resolve, abandon]);

  const relabel = useCallback((id: string, kind: WorkArtifactKind) => {
    setLink((prev) =>
      prev.state === "ambiguous"
        ? {
            ...prev,
            matches: prev.matches.map((m) =>
              m.id === id ? { ...m, kind } : m
            ),
          }
        : prev
    );
  }, []);

  return { link, retry: resolve, relabel };
}
