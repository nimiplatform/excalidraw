import { render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { NIMI_CONNECTION_REQUIRED_REASON_CODE } from "@nimiplatform/app-shell";

import type { ExcalidrawElement } from "@excalidraw/element/types";
import type { BinaryFiles } from "@excalidraw/excalidraw/types";
import type { NimiAppScope } from "@nimiplatform/app-shell";

import { appJotaiStore } from "../../app-jotai";
import { NimiShellHost } from "../../components/NimiShellHost";
import {
  deleteDrawingFromNimiPC,
  loadDrawingFromNimiPC,
  NIMI_DRAWINGS_INDEX_PATH,
  saveDrawingToNimiPC,
} from "../../nimi/pc-storage";
import {
  nimiActiveTasks,
  setNimiRuntimeOverride,
} from "../../nimi/runtime";
import {
  clearNimiSessionOnDisconnect,
  handleNimiScopeChange,
  INITIAL_NIMI_SESSION_STATE,
  nimiSessionAtom,
} from "../../nimi/session-state";

function createInMemoryNimiStorageScope(viewKey = "acct-1"): {
  scope: NimiAppScope;
  jsonStore: Map<string, unknown>;
  assetStore: Map<string, Uint8Array>;
  writeJsonSpy: ReturnType<typeof vi.fn>;
  assetWriteSpy: ReturnType<typeof vi.fn>;
} {
  const jsonStore = new Map<string, unknown>();
  const assetStore = new Map<string, Uint8Array>();

  const readJson = vi.fn(async (relativePath: string) => {
    if (!jsonStore.has(relativePath)) {
      const err = Object.assign(new Error("Not found"), { status: 404 });
      throw err;
    }
    const value = jsonStore.get(relativePath);
    return {
      value,
      sizeBytes: JSON.stringify(value).length,
    };
  });

  const writeJsonSpy = vi.fn(async (relativePath: string, value: unknown) => {
    jsonStore.set(relativePath, value);
    return {
      value,
      sizeBytes: JSON.stringify(value).length,
    };
  });

  const assetWriteSpy = vi.fn(
    async (input: { relativePath: string; body: Uint8Array | AsyncIterable<Uint8Array> }) => {
      let bytes: Uint8Array;
      if (ArrayBuffer.isView(input.body)) {
        bytes = new Uint8Array(
          input.body.buffer,
          input.body.byteOffset,
          input.body.byteLength,
        );
      } else {
        const chunks: Uint8Array[] = [];
        let total = 0;
        for await (const chunk of input.body) {
          chunks.push(chunk);
          total += chunk.byteLength;
        }
        bytes = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) {
          bytes.set(chunk, offset);
          offset += chunk.byteLength;
        }
      }
      assetStore.set(input.relativePath, bytes);
      const now = new Date().toISOString();
      return {
        relativePath: input.relativePath,
        sizeBytes: bytes.byteLength,
        sha256: `sha256:${"a".repeat(64)}`,
        createdAt: now,
        updatedAt: now,
      };
    },
  );

  const assetRead = vi.fn(async (input: { relativePath: string }) => {
    const bytes = assetStore.get(input.relativePath);
    if (!bytes) {
      throw Object.assign(new Error("Asset not found"), { status: 404 });
    }
    const now = new Date().toISOString();
    return {
      asset: {
        relativePath: input.relativePath,
        sizeBytes: bytes.byteLength,
        sha256: `sha256:${"a".repeat(64)}`,
        createdAt: now,
        updatedAt: now,
      },
      range: { offset: 0, length: bytes.byteLength, totalSize: bytes.byteLength },
      body: {
        async *[Symbol.asyncIterator]() {
          yield bytes;
        },
      },
    };
  });

  const assetRemove = vi.fn(async (relativePath: string) => {
    const existed = assetStore.delete(relativePath);
    return { removed: existed };
  });

  const scope = {
    viewKey,
    signal: new AbortController().signal,
    features: { modelSettings: true, localAgents: false, agentManagement: false },
    client: {
      storage: {
        readJson,
        writeJson: writeJsonSpy,
        removeJson: vi.fn(async (path: string) => ({
          removed: jsonStore.delete(path),
        })),
        assets: {
          write: assetWriteSpy,
          read: assetRead,
          remove: assetRemove,
        },
      },
    },
  } as unknown as NimiAppScope;

  return { scope, jsonStore, assetStore, writeJsonSpy, assetWriteSpy };
}

describe("Nimi Guest-Preview, PC Storage & Account Isolation", () => {
  afterEach(() => {
    setNimiRuntimeOverride(null);
    nimiActiveTasks.abortAll();
    appJotaiStore.set(nimiSessionAtom, INITIAL_NIMI_SESSION_STATE);
    vi.clearAllMocks();
  });

  it("mounts <nimi-shell> passively in guest-preview mode without ever invoking requireNimiRuntime", () => {
    const requireSpy = vi.fn();
    setNimiRuntimeOverride(requireSpy);

    const { container } = render(
      <NimiShellHost surfaceTone="light" excalidrawAPI={null} />,
    );

    const shellEl = container.querySelector("nimi-shell");
    expect(shellEl).not.toBeNull();
    expect(shellEl?.getAttribute("app-id")).toBe(
      "io.github.nimiplatform.excalidraw",
    );
    expect(shellEl?.getAttribute("access-mode")).toBe("guest-preview");
    expect(requireSpy).not.toHaveBeenCalled();
    expect(appJotaiStore.get(nimiSessionAtom).connected).toBe(false);
  });

  it("isolates guest drafts on connect: prompts once explicitly and NEVER silently uploads", async () => {
    const { scope, writeJsonSpy, assetWriteSpy } =
      createInMemoryNimiStorageScope("acct-guest-check");

    await handleNimiScopeChange(scope, "acct-guest-check", () => true);

    const state = appJotaiStore.get(nimiSessionAtom);
    expect(state.connected).toBe(true);
    expect(state.guestDraftImportPromptVisible).toBe(true);
    expect(state.drawings).toEqual([]);
    // Zero automatic writes to Nimi PC!
    expect(writeJsonSpy).not.toHaveBeenCalled();
    expect(assetWriteSpy).not.toHaveBeenCalled();
  });

  it("blocks Save to Nimi PC cleanly when disconnected without claiming saved", async () => {
    setNimiRuntimeOverride(async () => ({
      ok: false,
      reason: "disconnected",
      reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE,
      prompted: true,
    }));

    const result = await saveDrawingToNimiPC({
      title: "Architecture Draft",
      elements: [],
      appState: {} as any,
      files: {},
    });

    expect(result.ok).toBe(false);
    expect("blocked" in result && result.blocked.reason).toBe("disconnected");
    expect(appJotaiStore.get(nimiSessionAtom).lastConfirmedSavedAt).toBeNull();
  });

  it("saves, loads, and deletes a full .excalidraw scene (with embedded files) via Nimi PC storage", async () => {
    const { scope, jsonStore, assetStore } =
      createInMemoryNimiStorageScope("acct-save");
    setNimiRuntimeOverride(async () => ({ ok: true, scope }));

    const rect = {
      id: "rect-save-1",
      type: "rectangle",
      x: 100,
      y: 120,
      width: 200,
      height: 100,
      angle: 0,
      strokeColor: "#1e1e1e",
      backgroundColor: "transparent",
      fillStyle: "solid",
      strokeWidth: 2,
      strokeStyle: "solid",
      roughness: 1,
      opacity: 100,
      groupIds: [],
      frameId: null,
      index: "a0",
      roundness: null,
      seed: 123,
      version: 1,
      versionNonce: 456,
      isDeleted: false,
      boundElements: null,
      updated: 1,
      link: null,
      locked: false,
    } as unknown as ExcalidrawElement;

    const imageEl = {
      ...rect,
      id: "img-save-1",
      type: "image",
      fileId: "file-1",
      status: "saved",
      scale: [1, 1],
      crop: null,
    } as unknown as ExcalidrawElement;

    const files = {
      "file-1": {
        id: "file-1",
        mimeType: "image/png",
        dataURL: "data:image/png;base64,iVBORw0KGgo=",
        created: 100,
      },
    } as unknown as BinaryFiles;

    const saveRes = await saveDrawingToNimiPC({
      title: "System Design v1",
      elements: [rect, imageEl],
      appState: { viewBackgroundColor: "#ffffff" } as any,
      files,
    });

    expect(saveRes.ok).toBe(true);
    if (!saveRes.ok) {
      throw new Error("Expected save success");
    }
    expect(saveRes.data.saved.title).toBe("System Design v1");
    expect(saveRes.data.saved.elementCount).toBe(2);
    expect(jsonStore.has(NIMI_DRAWINGS_INDEX_PATH)).toBe(true);
    expect(assetStore.has(saveRes.data.saved.assetPath)).toBe(true);

    const loadRes = await loadDrawingFromNimiPC(saveRes.data.saved);
    if (!loadRes.ok) {
      throw new Error(
        `Expected load success, got: ${"error" in loadRes ? loadRes.error.message : loadRes.blocked.reason}`,
      );
    }
    expect(loadRes.data.elements).toHaveLength(2);
    expect(loadRes.data.elements[0].id).toBe("rect-save-1");
    expect(loadRes.data.appState.name).toBe("System Design v1");
    expect(loadRes.data.files["file-1"]).toBeDefined();

    const delRes = await deleteDrawingFromNimiPC(saveRes.data.saved);
    expect(delRes.ok).toBe(true);
    if (!delRes.ok) {
      throw new Error("Expected delete success");
    }
    expect(delRes.data).toHaveLength(0);
    expect(assetStore.has(saveRes.data.saved.assetPath)).toBe(false);
  });

  it("aborts in-flight AI tasks and purges private Nimi PC drawing cache on revocation/disconnect", async () => {
    const abortSpy = vi.fn();
    nimiActiveTasks.register(abortSpy);

    const { scope } = createInMemoryNimiStorageScope("acct-private");
    await handleNimiScopeChange(scope, "acct-private", () => false);
    appJotaiStore.set(nimiSessionAtom, (prev) => ({
      ...prev,
      activeDrawingId: "secret-drw",
      lastConfirmedSavedAt: "2026-12-18T00:00:00.000Z",
      drawings: [
        {
          id: "secret-drw",
          title: "Private Architecture",
          assetPath: "excalidraw/v1/drawings/secret-drw.excalidraw",
          elementCount: 12,
          sizeBytes: 2048,
          sha256: "sha256:123",
          createdAt: "2026-12-18T00:00:00.000Z",
          updatedAt: "2026-12-18T00:00:00.000Z",
        },
      ],
    }));

    clearNimiSessionOnDisconnect();

    expect(abortSpy).toHaveBeenCalledTimes(1);
    const cleared = appJotaiStore.get(nimiSessionAtom);
    expect(cleared.connected).toBe(false);
    expect(cleared.viewKey).toBeNull();
    expect(cleared.drawings).toEqual([]);
    expect(cleared.activeDrawingId).toBeNull();
    expect(cleared.lastConfirmedSavedAt).toBeNull();
  });
});
