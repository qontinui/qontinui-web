import { configureStore, createSlice } from "@reduxjs/toolkit";
import { afterEach, expect, it, vi } from "vitest";

// vitest's jsdom teardown closes the window, which drops pending animation
// frames, and then deletes every global it copied from it. Redux Toolkit's
// autoBatch enhancer (recharts builds such a store per chart) also holds a
// 100 ms Node timer that outlives that and calls a bare cancelAnimationFrame.
// These tests put the global in its torn-down state without ending the file.

const own = Object.getOwnPropertyDescriptor(globalThis, "cancelAnimationFrame");

afterEach(() => {
  if (own) Object.defineProperty(globalThis, "cancelAnimationFrame", own);
  vi.restoreAllMocks();
});

it("jsdom's own cancelAnimationFrame is the one in use while a test runs", async () => {
  const frame = vi.fn();
  cancelAnimationFrame(requestAnimationFrame(frame));
  // A later frame arriving shows the cancelled one had its chance to run.
  await new Promise((resolve) => requestAnimationFrame(resolve));
  expect(frame).not.toHaveBeenCalled();
});

it("a redux-toolkit batch timer that fires after teardown does not throw", async () => {
  // The frame never arrives, as after window.close().
  vi.spyOn(window, "requestAnimationFrame").mockReturnValue(1);
  const slice = createSlice({
    name: "late",
    initialState: { n: 0 },
    reducers: {
      bump: {
        reducer: (state) => {
          state.n += 1;
        },
        prepare: () => ({
          payload: undefined,
          meta: { RTK_autoBatch: true },
        }),
      },
    },
  });
  const store = configureStore({ reducer: slice.reducer });
  const notified = vi.fn();
  store.subscribe(notified);
  store.dispatch(slice.actions.bump());
  expect(notified).not.toHaveBeenCalled();

  Reflect.deleteProperty(globalThis, "cancelAnimationFrame");
  // Without the fallback in setup.ts the timer throws a ReferenceError before
  // it notifies, which vitest reports as an unhandled error.
  await vi.waitFor(() => expect(notified).toHaveBeenCalledTimes(1));
});
