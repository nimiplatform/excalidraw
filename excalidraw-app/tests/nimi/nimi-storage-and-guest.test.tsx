import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  isNimiSlotReady,
  NIMI_CONNECTION_REQUIRED_REASON_CODE,
} from "@nimiplatform/app-shell";

import type { ExcalidrawElement } from "@excalidraw/element/types";
import type {
  BinaryFiles,
  ExcalidrawImperativeAPI,
} from "@excalidraw/excalidraw/types";

import { appJotaiStore, Provider } from "../../app-jotai";
import { NimiDrawingsPanel } from "../../components/NimiDrawingsPanel";
import { NimiShellHost } from "../../components/NimiShellHost";
import {
  deleteDrawingFromNimiPC,
  listNimiDrawingsOnDemand,
  loadDrawingFromNimiPC,
  NIMI_DRAWINGS_INDEX_PATH,
  saveDrawingToNimiPC,
} from "../../nimi/pc-storage";
import {
  isActiveNimiSlotReady,
  nimiActiveTasks,
  setNimiRuntimeOverride,
  setNimiShellOverride,
} from "../../nimi/runtime";
import {
  handleNimiScopeChange,
  INITIAL_NIMI_SESSION_STATE,
  nimiSessionAtom,
} from "../../nimi/session-state";

import type {
  NimiAppScope,
  NimiShellElement,
  NimiShellSlotState,
} from "@nimiplatform/app-shell";

function createInMemoryNimiStorageScope(
  viewKey = "acct-1",
  notFoundErrorFactory: () => Error = () =>
    Object.assign(new Error("Entry not found"), { code: "not-found" }),
): {
  scope: NimiAppScope;
  jsonStore: Map<string, unknown>;
  assetStore: Map<string, Uint8Array>;
  readJsonSpy: ReturnType<typeof vi.fn>;
  writeJsonSpy: ReturnType<typeof vi.fn>;
  assetReadSpy: ReturnType<typeof vi.fn>;
  assetWriteSpy: ReturnType<typeof vi.fn>;
} {
  const jsonStore = new Map<string, unknown>();
  const assetStore = new Map<string, Uint8Array>();

  const readJson = vi.fn(async (relativePath: string) => {
    if (!jsonStore.has(relativePath)) {
      throw notFoundErrorFactory();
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
    async (input: {
      relativePath: string;
      body: Uint8Array | AsyncIterable<Uint8Array>;
    }) => {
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
      throw notFoundErrorFactory();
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
      range: {
        offset: 0,
        length: bytes.byteLength,
        totalSize: bytes.byteLength,
      },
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
    features: {
      modelSettings: true,
      localAgents: false,
      agentManagement: false,
    },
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

  return {
    scope,
    jsonStore,
    assetStore,
    readJsonSpy: readJson,
    writeJsonSpy,
    assetReadSpy: assetRead,
    assetWriteSpy,
  };
}

describe("Nimi Non-Intrusive Lifecycle, PC Storage & v2 Contracts", () => {
  afterEach(() => {
    setNimiRuntimeOverride(null);
    setNimiShellOverride(null);
    nimiActiveTasks.abortAll();
    appJotaiStore.set(nimiSessionAtom, INITIAL_NIMI_SESSION_STATE);
    window.localStorage.clear();
    vi.clearAllMocks();
  });

  it("mounts <nimi-shell> passively with zero children, zero auto-connect, and zero intrusive banners", () => {
    const requireSpy = vi.fn();
    setNimiRuntimeOverride(requireSpy);

    const { container } = render(
      <>
        <NimiShellHost surfaceTone="light" />
        <NimiDrawingsPanel excalidrawAPI={null} />
      </>,
    );

    const shellEl = container.querySelector("nimi-shell");
    expect(shellEl).not.toBeNull();
    expect(shellEl?.children.length).toBe(0);
    expect(shellEl?.getAttribute("app-id")).toBe(
      "io.github.nimiplatform.excalidraw",
    );
    expect(shellEl?.getAttribute("access-mode")).toBe("guest-preview");
    expect(requireSpy).not.toHaveBeenCalled();
    expect(appJotaiStore.get(nimiSessionAtom).connected).toBe(false);

    // Zero intrusive status copy, connection-rewritten button labels, or nag overlays
    const panelText = container.textContent ?? "";
    expect(panelText).not.toMatch(/Guest Preview/i);
    expect(panelText).not.toMatch(/Connected to Nimi/i);
    expect(panelText).not.toMatch(/Connect Nimi PC/i);
    expect(panelText).not.toMatch(/Local Guest Draft/i);
    expect(screen.getByRole("button", { name: "Refresh" })).toBeDefined();
  });

  it("keeps guest drafts separate on connect without nag modals or automatic uploads", async () => {
    const { scope, writeJsonSpy, assetWriteSpy } =
      createInMemoryNimiStorageScope("acct-guest-check");

    await handleNimiScopeChange({
      scope,
      viewKey: "acct-guest-check",
      retained: true,
      reason: "connected",
    });

    const { container } = render(<NimiDrawingsPanel excalidrawAPI={null} />);

    const state = appJotaiStore.get(nimiSessionAtom);
    expect(state.connected).toBe(true);
    expect(state.drawings).toEqual([]);
    expect(writeJsonSpy).not.toHaveBeenCalled();
    expect(assetWriteSpy).not.toHaveBeenCalled();
    expect(container.textContent ?? "").not.toMatch(/Local Guest Draft/i);
    expect(container.textContent ?? "").not.toMatch(/Save Guest Draft/i);
  });

  it("retains the active drawing across connections in the mounted view and clears it on a view switch", async () => {
    const host = render(<div />);
    const shell = host.container.ownerDocument.createElement("nimi-shell");
    host.container.appendChild(shell);
    const first = createInMemoryNimiStorageScope("connection-1");
    const second = createInMemoryNimiStorageScope("connection-2");
    const other = createInMemoryNimiStorageScope("connection-3");
    const publish = (scope: NimiAppScope | null, viewKey: string) => {
      Object.assign(shell, {
        scope,
        snapshot: {
          revoked: false,
          identity: { status: "signed-in", viewKey: "identity-1" },
          view: { scope, viewKey },
        },
      });
    };
    const change = (scope: NimiAppScope | null, viewKey: string) => {
      shell.dispatchEvent(
        new CustomEvent("nimi:scope-change", {
          detail: {
            scope,
            viewKey,
            retained: viewKey === "web-1",
            reason: scope ? "connected" : "transient-disconnect",
          },
        }),
      );
    };
    publish(first.scope, "web-1");
    render(<NimiShellHost surfaceTone="light" />);
    await waitFor(() =>
      expect(appJotaiStore.get(nimiSessionAtom).drawingsLoading).toBe(false),
    );
    expect(appJotaiStore.get(nimiSessionAtom).viewKey).toBe("web-1");
    appJotaiStore.set(nimiSessionAtom, (prev) => ({
      ...prev,
      activeDrawingId: "diagram-1",
      hasUnsavedChanges: true,
    }));
    publish(null, "web-1");
    change(null, "web-1");
    publish(second.scope, "web-1");
    change(second.scope, "web-1");
    change(first.scope, "stale-view");
    await waitFor(() =>
      expect(appJotaiStore.get(nimiSessionAtom).drawingsLoading).toBe(false),
    );
    expect(appJotaiStore.get(nimiSessionAtom)).toMatchObject({
      connected: true,
      viewKey: "web-1",
      activeDrawingId: "diagram-1",
      hasUnsavedChanges: true,
    });
    publish(other.scope, "web-2");
    change(other.scope, "web-2");
    expect(appJotaiStore.get(nimiSessionAtom).activeDrawingId).toBeNull();
    expect(appJotaiStore.get(nimiSessionAtom).hasUnsavedChanges).toBe(true);
    await waitFor(() =>
      expect(appJotaiStore.get(nimiSessionAtom).drawingsLoading).toBe(false),
    );
  });

  it("clears private session on initially revoked mount and stops in-flight saves/loads on revocation or view switch", async () => {
    window.localStorage.setItem(
      "excalidraw",
      JSON.stringify([{ id: "local-draft" }]),
    );

    const host = render(<div />);
    const shell = host.container.ownerDocument.createElement("nimi-shell");
    host.container.appendChild(shell);
    setNimiShellOverride(shell as unknown as NimiShellElement);

    // 1. Initial mount with snapshot.revoked === true clears private state immediately without wiping localStorage.
    appJotaiStore.set(nimiSessionAtom, {
      ...INITIAL_NIMI_SESSION_STATE,
      connected: true,
      viewKey: "web-revoked",
      activeDrawingId: "stale-id",
      drawings: [
        {
          id: "stale-id",
          title: "Stale Drawing",
          assetPath: "excalidraw/v1/drawings/stale-id.excalidraw",
          elementCount: 1,
          sizeBytes: 32,
          sha256: "sha256:aaa",
          createdAt: "2026-12-18T00:00:00.000Z",
          updatedAt: "2026-12-18T00:00:00.000Z",
        },
      ],
    });
    Object.assign(shell, {
      scope: null,
      snapshot: {
        revoked: true,
        identity: { status: "signed-in", viewKey: "identity-1" },
        view: null,
      },
    });
    render(<NimiShellHost surfaceTone="light" />);
    expect(appJotaiStore.get(nimiSessionAtom)).toMatchObject({
      connected: false,
      viewKey: null,
      activeDrawingId: null,
      drawings: [],
    });
    expect(window.localStorage.getItem("excalidraw")).toBe(
      JSON.stringify([{ id: "local-draft" }]),
    );

    // 2. Mid-flight save stops before writing index when session is revoked.
    const accountA = createInMemoryNimiStorageScope("connection-save-1");
    let releaseReadA!: () => void;
    const origReadJson = accountA.readJsonSpy.getMockImplementation()!;
    accountA.readJsonSpy.mockImplementationOnce(async (path: string) => {
      await new Promise<void>((resolve) => {
        releaseReadA = resolve;
      });
      return origReadJson(path);
    });
    Object.assign(shell, {
      scope: accountA.scope,
      snapshot: {
        revoked: false,
        identity: { status: "signed-in", viewKey: "identity-1" },
        view: { scope: accountA.scope, viewKey: "web-A" },
      },
    });
    setNimiRuntimeOverride(async () => ({ ok: true, scope: accountA.scope }));

    const pendingSave = saveDrawingToNimiPC({
      title: "Revoked Mid-Flight",
      elements: [],
      appState: {} as any,
      files: {},
    });
    await waitFor(() => expect(releaseReadA).toBeDefined());

    Object.assign(shell, {
      scope: null,
      snapshot: {
        revoked: true,
        identity: { status: "signed-in", viewKey: "identity-1" },
        view: null,
      },
    });
    shell.dispatchEvent(new CustomEvent("nimi:revoked"));
    releaseReadA();

    const saveRes = await pendingSave;
    expect(saveRes.ok).toBe(false);
    if (!saveRes.ok && "blocked" in saveRes) {
      expect(saveRes.blocked.reason).toBe("revoked");
    } else {
      throw new Error("Expected revoked blocked result");
    }
    expect(accountA.assetWriteSpy).not.toHaveBeenCalled();
    expect(accountA.writeJsonSpy).not.toHaveBeenCalled();

    // 3. Mid-flight load stops and refuses to return Account A's drawing if account switched to Account B.
    const accountA2 = createInMemoryNimiStorageScope("connection-load-a");
    const accountB = createInMemoryNimiStorageScope("connection-load-b");
    Object.assign(shell, {
      scope: accountA2.scope,
      snapshot: {
        revoked: false,
        identity: { status: "signed-in", viewKey: "identity-1" },
        view: { scope: accountA2.scope, viewKey: "web-A" },
      },
    });
    setNimiRuntimeOverride(async () => ({ ok: true, scope: accountA2.scope }));
    const savedA = await saveDrawingToNimiPC({
      title: "Secret Account A Board",
      elements: [],
      appState: { viewBackgroundColor: "#ffffff" } as any,
      files: {},
    });
    expect(savedA.ok).toBe(true);
    if (!savedA.ok) {
      throw new Error("Expected seed save");
    }

    let releaseAssetReadA!: () => void;
    const origAssetRead = accountA2.assetReadSpy.getMockImplementation()!;
    accountA2.assetReadSpy.mockImplementationOnce(
      async (input: { relativePath: string }) => {
        await new Promise<void>((resolve) => {
          releaseAssetReadA = resolve;
        });
        return origAssetRead(input);
      },
    );

    const pendingLoad = loadDrawingFromNimiPC(savedA.data.saved);
    await waitFor(() => expect(releaseAssetReadA).toBeDefined());

    // Switch to Account B while Account A's drawing read is still in flight.
    Object.assign(shell, {
      scope: accountB.scope,
      snapshot: {
        revoked: false,
        identity: { status: "signed-in", viewKey: "identity-2" },
        view: { scope: accountB.scope, viewKey: "web-B" },
      },
    });
    shell.dispatchEvent(
      new CustomEvent("nimi:scope-change", {
        detail: {
          scope: accountB.scope,
          viewKey: "web-B",
          retained: false,
          reason: "connected",
        },
      }),
    );
    releaseAssetReadA();

    const loadRes = await pendingLoad;
    expect(loadRes.ok).toBe(false);
    if (!loadRes.ok && "blocked" in loadRes) {
      expect(loadRes.blocked.reason).toBe("disconnected");
    } else {
      throw new Error("Expected blocked result after account switch");
    }
  });

  it("preserves user working state, drawings cache, and localStorage on transient nimi:scope-change disconnect", async () => {
    const { container } = render(<NimiShellHost surfaceTone="light" />);
    const shellEl = container.querySelector("nimi-shell");
    expect(shellEl).not.toBeNull();

    window.localStorage.setItem("excalidraw", JSON.stringify([{ id: "el-1" }]));

    const { scope } = createInMemoryNimiStorageScope("acct-transient");
    await handleNimiScopeChange({
      scope,
      viewKey: "acct-transient",
      retained: true,
      reason: "connected",
    });

    const cachedDrawing = {
      id: "drw-retained",
      title: "Architecture Map",
      assetPath: "excalidraw/v1/drawings/drw-retained.excalidraw",
      elementCount: 5,
      sizeBytes: 1024,
      sha256: "sha256:abc",
      createdAt: "2026-12-18T00:00:00.000Z",
      updatedAt: "2026-12-18T00:00:00.000Z",
    };

    appJotaiStore.set(nimiSessionAtom, (prev) => ({
      ...prev,
      activeDrawingId: cachedDrawing.id,
      activeDrawingTitle: cachedDrawing.title,
      lastConfirmedSavedAt: cachedDrawing.updatedAt,
      drawings: [cachedDrawing],
    }));

    const abortSpy = vi.fn();
    nimiActiveTasks.register(abortSpy);

    shellEl!.dispatchEvent(
      new CustomEvent("nimi:disconnected", {
        detail: { manual: false, retained: true },
      }),
    );
    shellEl!.dispatchEvent(
      new CustomEvent("nimi:scope-change", {
        detail: {
          scope: null,
          viewKey: "acct-transient",
          retained: true,
          reason: "transient-disconnect",
        },
      }),
    );

    expect(abortSpy).toHaveBeenCalledTimes(1);

    const preserved = appJotaiStore.get(nimiSessionAtom);
    expect(preserved.viewKey).toBe("acct-transient");
    expect(preserved.drawings).toEqual([cachedDrawing]);
    expect(preserved.activeDrawingId).toBe("drw-retained");
    expect(preserved.activeDrawingTitle).toBe("Architecture Map");
    expect(preserved.lastConfirmedSavedAt).toBe(cachedDrawing.updatedAt);
    expect(window.localStorage.getItem("excalidraw")).toBe(
      JSON.stringify([{ id: "el-1" }]),
    );
  });

  it("clears only in-memory private Nimi PC drawing cache on explicit signed-out and nimi:revoked without wiping local drafts", async () => {
    const { container } = render(<NimiShellHost surfaceTone="light" />);
    const shellEl = container.querySelector("nimi-shell");
    expect(shellEl).not.toBeNull();

    window.localStorage.setItem(
      "excalidraw",
      JSON.stringify([{ id: "local-1" }]),
    );

    const { scope } = createInMemoryNimiStorageScope("acct-private");
    await handleNimiScopeChange({
      scope,
      viewKey: "acct-private",
      retained: true,
      reason: "connected",
    });

    appJotaiStore.set(nimiSessionAtom, (prev) => ({
      ...prev,
      activeDrawingId: "secret-drw",
      activeDrawingTitle: "Private Architecture",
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

    const abortSpy = vi.fn();
    nimiActiveTasks.register(abortSpy);

    shellEl!.dispatchEvent(
      new CustomEvent("nimi:scope-change", {
        detail: {
          scope: null,
          viewKey: null,
          retained: false,
          reason: "signed-out",
        },
      }),
    );

    expect(abortSpy).toHaveBeenCalledTimes(1);
    const cleared = appJotaiStore.get(nimiSessionAtom);
    expect(cleared.connected).toBe(false);
    expect(cleared.viewKey).toBeNull();
    expect(cleared.drawings).toEqual([]);
    expect(cleared.activeDrawingId).toBeNull();
    expect(cleared.lastConfirmedSavedAt).toBeNull();
    expect(cleared.activeDrawingTitle).toBe("Private Architecture");
    expect(window.localStorage.getItem("excalidraw")).toBe(
      JSON.stringify([{ id: "local-1" }]),
    );

    // Also verify nimi:revoked aborts tasks and clears private drawing cache
    const revokeAbortSpy = vi.fn();
    nimiActiveTasks.register(revokeAbortSpy);
    appJotaiStore.set(nimiSessionAtom, (prev) => ({
      ...prev,
      connected: true,
      viewKey: "acct-private",
      drawings: [
        {
          id: "secret-drw-2",
          title: "Secret 2",
          assetPath: "excalidraw/v1/drawings/secret-drw-2.excalidraw",
          elementCount: 1,
          sizeBytes: 64,
          sha256: "sha256:456",
          createdAt: "2026-12-18T00:00:00.000Z",
          updatedAt: "2026-12-18T00:00:00.000Z",
        },
      ],
    }));

    shellEl!.dispatchEvent(
      new CustomEvent("nimi:revoked", { detail: { reasonCode: "REVOKED" } }),
    );
    expect(revokeAbortSpy).toHaveBeenCalledTimes(1);
    expect(appJotaiStore.get(nimiSessionAtom).drawings).toEqual([]);
    expect(window.localStorage.getItem("excalidraw")).toBe(
      JSON.stringify([{ id: "local-1" }]),
    );
  });

  it("handles carrier-neutral not-found errors via isNimiStorageNotFoundError and propagates real errors", async () => {
    for (const notFoundError of [
      Object.assign(new Error("Missing"), { code: "not-found" }),
      Object.assign(new Error("Missing"), {
        reasonCode: "APP_STORAGE_ENTRY_NOT_FOUND",
      }),
      Object.assign(new Error("Missing"), { grpcCode: 5 }),
    ]) {
      const { scope } = createInMemoryNimiStorageScope(
        "acct-not-found",
        () => notFoundError,
      );
      setNimiRuntimeOverride(async () => ({ ok: true, scope }));

      const listed = await listNimiDrawingsOnDemand();
      expect(listed).toEqual({ ok: true, data: [] });
    }

    // Non-not-found errors must NOT be swallowed as empty lists
    const { scope } = createInMemoryNimiStorageScope("acct-error", () =>
      Object.assign(new Error("Permission denied"), {
        code: "permission-denied",
      }),
    );
    setNimiRuntimeOverride(async () => ({ ok: true, scope }));

    const failed = await listNimiDrawingsOnDemand();
    expect(failed.ok).toBe(false);
    if (!failed.ok && "error" in failed) {
      expect(failed.error.message).toBe("Permission denied");
    } else {
      throw new Error("Expected storage error to propagate");
    }
  });

  it("returns quietly without error alert when requireNimiRuntime reports connection-required", async () => {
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

    const fakeApi = {
      getSceneElements: () => [],
      getAppState: () => ({ name: "Draft" }),
      getFiles: () => ({}),
    } as unknown as ExcalidrawImperativeAPI;

    render(
      <Provider store={appJotaiStore}>
        <NimiDrawingsPanel excalidrawAPI={fakeApi} />
      </Provider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Save New to Nimi PC" }),
    );

    await waitFor(() => {
      expect(
        (
          screen.getByRole("button", {
            name: "Save New to Nimi PC",
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(false);
    });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("checks slot readiness through official isNimiSlotReady helper", () => {
    const readySlot: NimiShellSlotState = {
      slotId: "main",
      capabilityContract: "text.generate",
      label: "Diagram & Wireframe AI",
      modelName: "qwen",
      source: "local",
      posture: "local-configured",
      ready: true,
    };
    const unsetSlot: NimiShellSlotState = {
      slotId: "illustration",
      capabilityContract: "image.generate",
      label: "Canvas Illustration",
      modelName: "",
      source: "unset",
      posture: "unset",
      ready: false,
    };

    expect(isNimiSlotReady(readySlot)).toBe(true);
    expect(isNimiSlotReady(unsetSlot)).toBe(false);

    setNimiShellOverride({
      getSlotState: (slotId: string) =>
        slotId === "main" ? readySlot : unsetSlot,
    } as unknown as NimiShellElement);

    expect(isActiveNimiSlotReady("main")).toBe(true);
    expect(isActiveNimiSlotReady("illustration")).toBe(false);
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
        `Expected load success, got: ${
          "error" in loadRes ? loadRes.error.message : loadRes.blocked.reason
        }`,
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

  it("preserves unsaved canvas edits and chosen drawing name when PC save login is cancelled, then saves cleanly once connected", async () => {
    window.localStorage.setItem(
      "excalidraw",
      JSON.stringify([{ id: "guest-shape-1" }]),
    );
    appJotaiStore.set(nimiSessionAtom, {
      ...INITIAL_NIMI_SESSION_STATE,
      hasUnsavedChanges: true,
    });

    const rect = {
      id: "guest-shape-1",
      type: "rectangle",
      x: 40,
      y: 60,
      width: 160,
      height: 90,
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
      seed: 1,
      version: 1,
      versionNonce: 2,
      isDeleted: false,
      boundElements: null,
      updated: 1,
      link: null,
      locked: false,
    } as unknown as ExcalidrawElement;

    const updateScene = vi.fn();
    const fakeApi = {
      getSceneElements: () => [rect],
      getAppState: () => ({ name: "Draft", viewBackgroundColor: "#ffffff" }),
      getFiles: () => ({}),
      addFiles: vi.fn(),
      updateScene,
      setViewport: vi.fn(),
    } as unknown as ExcalidrawImperativeAPI;

    setNimiRuntimeOverride(async () => ({
      ok: false,
      reason: "signed-out",
      reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE,
      prompted: true,
    }));

    render(
      <Provider store={appJotaiStore}>
        <NimiDrawingsPanel excalidrawAPI={fakeApi} />
      </Provider>,
    );

    const titleInput = screen.getByLabelText(
      "Drawing Name",
    ) as HTMLInputElement;
    fireEvent.change(titleInput, { target: { value: "Roadmap Sketch" } });
    fireEvent.click(
      screen.getByRole("button", { name: "Save New to Nimi PC" }),
    );

    await waitFor(() => {
      expect(
        (
          screen.getByRole("button", {
            name: "Save New to Nimi PC",
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(false);
    });
    expect(screen.queryByRole("alert")).toBeNull();

    // Cancelling login must preserve canvas, localStorage draft, chosen title, and unsaved state
    expect(updateScene).not.toHaveBeenCalled();
    expect(window.localStorage.getItem("excalidraw")).toBe(
      JSON.stringify([{ id: "guest-shape-1" }]),
    );
    expect(titleInput.value).toBe("Roadmap Sketch");
    expect(appJotaiStore.get(nimiSessionAtom).hasUnsavedChanges).toBe(true);
    expect(appJotaiStore.get(nimiSessionAtom).activeDrawingId).toBeNull();

    // Now connect Nimi PC and save to the user-chosen destination
    const { scope, assetStore } =
      createInMemoryNimiStorageScope("acct-after-cancel");
    setNimiRuntimeOverride(async () => ({ ok: true, scope }));

    fireEvent.click(
      screen.getByRole("button", { name: "Save New to Nimi PC" }),
    );

    await waitFor(() => {
      expect(
        screen.getByText('Saved "Roadmap Sketch" to Nimi PC.'),
      ).toBeDefined();
    });

    const savedState = appJotaiStore.get(nimiSessionAtom);
    expect(savedState.activeDrawingTitle).toBe("Roadmap Sketch");
    expect(savedState.activeDrawingId).not.toBeNull();
    expect(savedState.hasUnsavedChanges).toBe(false);
    expect(assetStore.size).toBe(1);
    expect(screen.getByRole("button", { name: "Save Copy" })).toBeDefined();
  });
});
