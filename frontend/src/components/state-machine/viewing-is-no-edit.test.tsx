/** Opening the state machine shows a project. It must not change it. */

import { act, render, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { State, Transition } from "@/hooks/automation";
import { isTrackingSuppressed } from "@/lib/sync/tracking-suppression";
import { useStateMachineHandlers } from "./_hooks/useStateMachineHandlers";
import { TransitionPositionManager } from "./TransitionPositionManager";

vi.mock("@xyflow/react", () => ({
  useReactFlow: () => ({ getNodes: () => [] }),
}));

const state = (id: string, y: number) =>
  ({ id, name: id, position: { x: 0, y } }) as State;
const states = [state("s1", 0), state("s2", 600)];

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

it("the position of a transition is filled in without being tracked", () => {
  const writes: { transition: Transition; suppressed: boolean }[] = [];
  render(
    <TransitionPositionManager
      transitions={[
        {
          id: "t1",
          type: "OutgoingTransition",
          fromState: "s1",
          activateStates: ["s2"],
        } as never,
      ]}
      states={states}
      updateTransition={(transition) =>
        writes.push({ transition, suppressed: isTrackingSuppressed() })
      }
    />
  );
  expect(writes).toMatchObject([
    { transition: { id: "t1", position: { y: 359 } }, suppressed: true },
  ]);
});

it("states are laid out after the user adds one, not after a load", () => {
  const updateState = vi.fn();
  const props = (shown: State[]) =>
    ({
      states: shown,
      transitions: [],
      nodes: shown.map(({ id, position }) => ({ id, position, data: {} })),
      edges: [],
      selectedNode: null,
      isDraggingRef: { current: false },
      setPreselectedOriginState: vi.fn(),
      setOutgoingTransitionDialogOpen: vi.fn(),
      addState: vi.fn(),
      updateState,
    }) as unknown as Parameters<typeof useStateMachineHandlers>[0];
  const { result, rerender } = renderHook(useStateMachineHandlers, {
    initialProps: props([]),
  });
  rerender(props(states));
  vi.advanceTimersByTime(1_000);
  expect(updateState).not.toHaveBeenCalled();

  act(() => result.current.handleAddState());
  rerender(props([...states, state("s3", 0)]));
  vi.advanceTimersByTime(1_000);
  expect(updateState).toHaveBeenCalledTimes(3);
});
