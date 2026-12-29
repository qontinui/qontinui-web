// One slice of the sub-space drawer matrix: see src/test/subspaceDetailMatrixCases.tsx.

import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { vi } from "vitest";
import type { MatrixState } from "@/test/subspaceDetailMatrixCases";

const state = vi.hoisted(
  (): MatrixState => ({
    probe: {
      data: undefined,
      isLoading: false,
      isError: false,
      error: null,
      dataUpdatedAt: 0,
      errorUpdatedAt: 0,
    },
    catalog: undefined,
    raw: {},
  })
);

vi.mock("../_hooks/useDigitalTwinSubspaces", () => ({
  useDigitalTwinSubspaces: () => state.probe,
}));
vi.mock("../_hooks/useTwinCatalog", () => ({
  useTwinCatalog: () => ({
    data: state.catalog,
    isLoading: false,
    isError: false,
    error: null,
  }),
}));
vi.mock("../_hooks/useSubspaceRaw", () => ({
  // As the real hook: nothing is read unless the drawer enables the read.
  useSubspaceRaw: (id: string | null, enabled: boolean) => ({
    data: undefined,
    isLoading: false,
    isError: false,
    error: null,
    dataUpdatedAt: 0,
    errorUpdatedAt: 0,
    ...(enabled && id ? state.raw[id] : undefined),
  }),
}));
vi.mock("@qontinui/ui-bridge/react", () => ({
  useUIElement: () => ({ ref: () => {} }),
}));

import { runMatrixSlice } from "@/test/subspaceDetailMatrixCases";

runMatrixSlice(state, basename(fileURLToPath(import.meta.url)));
