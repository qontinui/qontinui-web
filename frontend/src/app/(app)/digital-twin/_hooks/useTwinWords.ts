"use client";

import { usePresentationMode } from "@/components/presentation";
import { operatorWords } from "../_lib/words/operator";
import { presentedWords } from "../_lib/words/presented";
import type { TwinWords } from "../_lib/words/types";

/**
 * The page's words for who is reading it: the operator's, or plain ones while
 * presenting. The one place that choice is made, so no string can take the
 * other side of it.
 */
export function useTwinWords(): TwinWords {
  return usePresentationMode().presenting ? presentedWords : operatorWords;
}
