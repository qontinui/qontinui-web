import { renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import type { Monitor } from "@/lib/schemas/geometry";
import type { UseTransitionAnimationResult } from "../TransitionAnimationController";
import { useTransitionCanvasData } from "./useTransitionCanvasData";

const size = { width: 1920, height: 1080 };
const monitors = [0, 1, 2].map((index) => ({
  index,
  x: index * 1920,
  y: 0,
  ...size,
})) as Monitor[];

it("shows the displays of images and of places", () => {
  const origin = {
    stateImages: [{ monitors: [0], patterns: [{ offsetX: 1, offsetY: 1 }] }],
  };
  const target = { locations: [{ x: 10, y: 20, monitors: [1] }] };
  const animation = {
    data: { originStates: [origin], targetStates: [target] },
  } as unknown as UseTransitionAnimationResult;
  const { result } = renderHook(() =>
    useTransitionCanvasData(animation, [], monitors)
  );
  expect(result.current.monitorsWithElements).toEqual([0, 1]);
});
