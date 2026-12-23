import { expect, it, vi } from "vitest";
import lock from "../../../package-lock.json";

it("points Monaco's loader at web's own origin, at the lock's version, once", async () => {
  const react = await vi.importActual<{
    default: unknown;
    loader: { config: (config: object) => void };
  }>("@monaco-editor/react");
  const config = vi.spyOn(react.loader, "config");

  const wrapper = await import("./code-editor");

  const version = lock.packages["node_modules/monaco-editor"].version;
  expect(config).toHaveBeenCalledTimes(1);
  expect(config).toHaveBeenCalledWith({
    paths: { vs: `/monaco/${version}/vs` },
  });
  expect(wrapper.default).toBe(react.default);
});
