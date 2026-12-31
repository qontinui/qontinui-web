/**
 * Testing Library, with `render` and `renderHook` inside the console's overview
 * view. An overview component rendered with nothing saying whose view it is in
 * throws (`view-context.tsx`), so a test of one says it by importing from here.
 */

import {
  render as rtlRender,
  renderHook as rtlRenderHook,
  type RenderHookOptions,
  type RenderHookResult,
  type RenderOptions,
  type RenderResult,
} from "@testing-library/react";
import type { ComponentType, ReactElement, ReactNode } from "react";
import {
  OverviewViewProvider,
  teamOverviewView,
  type OverviewView,
} from "../view-context";

export * from "@testing-library/react";

/** The console, with project `t1` selected. */
export const TEAM_VIEW: OverviewView = teamOverviewView(
  {
    tenants: [{ id: "t1", slug: "project-one", name: "Project One" }],
    activeTenantId: "t1",
    loading: false,
    error: null,
  },
  "u1"
);

type Wrapper = ComponentType<{ children: ReactNode }>;

function inTeamView(Inner: Wrapper | undefined): Wrapper {
  return function InTeamView({ children }) {
    return (
      <OverviewViewProvider view={TEAM_VIEW}>
        {Inner ? <Inner>{children}</Inner> : children}
      </OverviewViewProvider>
    );
  };
}

export function render(
  ui: ReactElement,
  options: Omit<RenderOptions, "queries"> = {}
): RenderResult {
  return rtlRender(ui, {
    ...options,
    wrapper: inTeamView(options.wrapper as Wrapper | undefined),
  });
}

export function renderHook<Result, Props>(
  hook: (props: Props) => Result,
  options: Omit<RenderHookOptions<Props>, "queries"> = {}
): RenderHookResult<Result, Props> {
  return rtlRenderHook(hook, {
    ...options,
    wrapper: inTeamView(options.wrapper as Wrapper | undefined),
  });
}
