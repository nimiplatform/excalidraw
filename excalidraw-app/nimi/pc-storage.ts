import {
  restoreAppState,
  restoreElements,
  serializeAsJSON,
} from "@excalidraw/excalidraw";

import {
  isNimiStorageNotFoundError,
  type NimiLocalAppAssetRecord,
  type NimiLocalAppAssetsClient,
} from "@nimiplatform/sdk/app";

import type { ExcalidrawElement } from "@excalidraw/element/types";
import type {
  AppState,
  BinaryFiles,
  ExcalidrawImperativeAPI,
} from "@excalidraw/excalidraw/types";

import {
  getNimiSessionInvalidationEpoch,
  guardNimiRuntime,
  isNimiConnectionRequiredResult,
  isNimiSessionRevoked,
  NIMI_CONNECTION_REQUIRED_REASON_CODE,
  resolveAdmittedNimiViewKey,
} from "./runtime";

import type {
  NimiAppScope,
  NimiRequireRuntimeBlockedResult,
} from "@nimiplatform/app-shell";
import type { JsonValue } from "@nimiplatform/sdk/types";

export const NIMI_DRAWINGS_INDEX_PATH = "excalidraw/v1/drawings-index.json";
export const NIMI_DRAWINGS_ASSET_PREFIX = "excalidraw/v1/drawings/";
const ASSET_CHUNK_BYTES = 512 * 1024;

export interface NimiSavedDrawingMeta {
  readonly id: string;
  readonly title: string;
  readonly assetPath: string;
  readonly elementCount: number;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface NimiDrawingsIndex {
  readonly format: "nimi.excalidraw.drawings/v1";
  readonly updatedAt: string;
  readonly drawings: readonly NimiSavedDrawingMeta[];
}

export type NimiStorageActionResult<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly blocked: NimiRequireRuntimeBlockedResult }
  | { readonly ok: false; readonly error: Error };

type RuntimeStorageSurface = {
  readonly readJson: NimiAppScope["client"]["storage"]["readJson"];
  readonly writeJson: NimiAppScope["client"]["storage"]["writeJson"];
  readonly assets: Pick<NimiLocalAppAssetsClient, "write" | "read" | "remove">;
};

function createDrawingId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID().replace(/-/g, "").slice(0, 16);
  }
  return `drw${Date.now().toString(36)}${Math.random()
    .toString(36)
    .slice(2, 8)}`;
}

function asChunkedStream(bytes: Uint8Array): AsyncIterable<Uint8Array> {
  return {
    async *[Symbol.asyncIterator]() {
      for (
        let offset = 0;
        offset < bytes.byteLength;
        offset += ASSET_CHUNK_BYTES
      ) {
        yield bytes.subarray(
          offset,
          Math.min(bytes.byteLength, offset + ASSET_CHUNK_BYTES),
        );
      }
    },
  };
}

async function readAssetUtf8(
  assets: Pick<NimiLocalAppAssetsClient, "read">,
  relativePath: string,
): Promise<{ asset: NimiLocalAppAssetRecord; text: string }> {
  const result = await assets.read({ relativePath });
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of result.body) {
    chunks.push(chunk);
    total += chunk.byteLength;
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return {
    asset: result.asset,
    text: new TextDecoder().decode(merged),
  };
}

function parseDrawingsIndex(value: unknown): NimiSavedDrawingMeta[] {
  if (!value || typeof value !== "object") {
    return [];
  }
  const doc = value as Partial<NimiDrawingsIndex>;
  if (
    doc.format !== "nimi.excalidraw.drawings/v1" ||
    !Array.isArray(doc.drawings)
  ) {
    return [];
  }
  const valid: NimiSavedDrawingMeta[] = [];
  for (const entry of doc.drawings) {
    if (
      entry &&
      typeof entry === "object" &&
      typeof entry.id === "string" &&
      typeof entry.title === "string" &&
      typeof entry.assetPath === "string" &&
      entry.assetPath.startsWith(NIMI_DRAWINGS_ASSET_PREFIX)
    ) {
      valid.push({
        id: entry.id,
        title: entry.title,
        assetPath: entry.assetPath,
        elementCount:
          typeof entry.elementCount === "number" ? entry.elementCount : 0,
        sizeBytes: typeof entry.sizeBytes === "number" ? entry.sizeBytes : 0,
        sha256: typeof entry.sha256 === "string" ? entry.sha256 : "",
        createdAt:
          typeof entry.createdAt === "string"
            ? entry.createdAt
            : new Date(0).toISOString(),
        updatedAt:
          typeof entry.updatedAt === "string"
            ? entry.updatedAt
            : new Date(0).toISOString(),
      });
    }
  }
  return valid.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

async function readIndexFromStorage(
  storage: RuntimeStorageSurface,
): Promise<NimiSavedDrawingMeta[]> {
  try {
    const doc = await storage.readJson(NIMI_DRAWINGS_INDEX_PATH);
    return parseDrawingsIndex(doc.value);
  } catch (error) {
    if (isNimiStorageNotFoundError(error)) {
      return [];
    }
    throw error;
  }
}

async function writeIndexToStorage(
  storage: RuntimeStorageSurface,
  drawings: readonly NimiSavedDrawingMeta[],
  now: string,
): Promise<void> {
  const payload: NimiDrawingsIndex = {
    format: "nimi.excalidraw.drawings/v1",
    updatedAt: now,
    drawings: [...drawings].sort((a, b) =>
      b.updatedAt.localeCompare(a.updatedAt),
    ),
  };
  await storage.writeJson(
    NIMI_DRAWINGS_INDEX_PATH,
    payload as unknown as JsonValue,
  );
}

function createStaleScopeBlockedResult(): NimiRequireRuntimeBlockedResult {
  return {
    ok: false,
    reason: isNimiSessionRevoked() ? "revoked" : "disconnected",
    reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE,
    prompted: false,
  };
}

function beginScopedStorageOp(
  scope: NimiAppScope,
): { readonly isCurrent: () => boolean } | null {
  const viewKey = resolveAdmittedNimiViewKey(scope);
  if (!viewKey) {
    return null;
  }
  const startEpoch = getNimiSessionInvalidationEpoch();
  return {
    isCurrent: () =>
      getNimiSessionInvalidationEpoch() === startEpoch &&
      resolveAdmittedNimiViewKey(scope) === viewKey,
  };
}

/**
 * Passively reads the saved drawing index using an already-connected scope.
 * Never triggers Nimi Center or login prompts on its own.
 */
export async function listNimiDrawingsPassive(
  scope: NimiAppScope,
): Promise<NimiSavedDrawingMeta[]> {
  if (scope.signal.aborted) {
    return [];
  }
  return readIndexFromStorage(scope.client.storage);
}

/**
 * User-initiated load/refresh of saved Nimi PC drawings.
 */
export async function listNimiDrawingsOnDemand(): Promise<
  NimiStorageActionResult<NimiSavedDrawingMeta[]>
> {
  const guard = await guardNimiRuntime({
    feature: "Nimi PC Drawings",
    action: "storage",
  });
  if (!guard.ok) {
    if (isNimiConnectionRequiredResult(guard)) {
      return { ok: false, blocked: guard };
    }
    return {
      ok: false,
      error: new Error("Nimi PC storage unavailable."),
    };
  }
  const op = beginScopedStorageOp(guard.scope);
  if (!op) {
    return { ok: false, blocked: createStaleScopeBlockedResult() };
  }
  try {
    const drawings = await readIndexFromStorage(guard.scope.client.storage);
    if (!op.isCurrent()) {
      return { ok: false, blocked: createStaleScopeBlockedResult() };
    }
    return { ok: true, data: drawings };
  } catch (error) {
    if (!op.isCurrent()) {
      return { ok: false, blocked: createStaleScopeBlockedResult() };
    }
    return {
      ok: false,
      error: error instanceof Error ? error : new Error(String(error)),
    };
  }
}

/**
 * Explicitly saves the provided Excalidraw scene (`.excalidraw` JSON + embedded
 * binary image files) to Nimi PC Runtime managed storage (`assets` + JSON index).
 */
export async function saveDrawingToNimiPC(input: {
  readonly title: string;
  readonly existingId?: string | null;
  readonly elements: readonly ExcalidrawElement[];
  readonly appState: AppState;
  readonly files: BinaryFiles;
}): Promise<
  NimiStorageActionResult<{
    readonly saved: NimiSavedDrawingMeta;
    readonly drawings: readonly NimiSavedDrawingMeta[];
  }>
> {
  const guard = await guardNimiRuntime({
    feature: "Save to Nimi PC",
    action: "storage",
  });
  if (!guard.ok) {
    if (isNimiConnectionRequiredResult(guard)) {
      return { ok: false, blocked: guard };
    }
    return {
      ok: false,
      error: new Error("Nimi PC storage unavailable."),
    };
  }

  const op = beginScopedStorageOp(guard.scope);
  if (!op) {
    return { ok: false, blocked: createStaleScopeBlockedResult() };
  }

  const storage = guard.scope.client.storage;
  const now = new Date().toISOString();
  const cleanTitle = input.title.trim() || "Untitled Whiteboard";
  const nonDeleted = input.elements.filter((el) => !el.isDeleted);

  try {
    const existingList = await readIndexFromStorage(storage);
    if (!op.isCurrent()) {
      return { ok: false, blocked: createStaleScopeBlockedResult() };
    }
    const existing = input.existingId
      ? existingList.find((item) => item.id === input.existingId)
      : undefined;

    const id = existing?.id ?? createDrawingId();
    const assetPath = `${NIMI_DRAWINGS_ASSET_PREFIX}${id}.excalidraw`;

    const serialized = serializeAsJSON(
      nonDeleted,
      { ...input.appState, name: cleanTitle },
      input.files,
      "local",
    );
    const bytes = new TextEncoder().encode(serialized);

    const record = await storage.assets.write({
      relativePath: assetPath,
      body:
        bytes.byteLength > ASSET_CHUNK_BYTES ? asChunkedStream(bytes) : bytes,
      mediaType: "application/json",
      overwrite: true,
    });
    if (!op.isCurrent()) {
      return { ok: false, blocked: createStaleScopeBlockedResult() };
    }

    const saved: NimiSavedDrawingMeta = {
      id,
      title: cleanTitle,
      assetPath,
      elementCount: nonDeleted.length,
      sizeBytes: record.sizeBytes,
      sha256: record.sha256,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    const nextDrawings = [
      saved,
      ...existingList.filter((item) => item.id !== id),
    ];
    await writeIndexToStorage(storage, nextDrawings, now);
    if (!op.isCurrent()) {
      return { ok: false, blocked: createStaleScopeBlockedResult() };
    }

    return {
      ok: true,
      data: {
        saved,
        drawings: nextDrawings,
      },
    };
  } catch (error) {
    if (!op.isCurrent()) {
      return { ok: false, blocked: createStaleScopeBlockedResult() };
    }
    return {
      ok: false,
      error: error instanceof Error ? error : new Error(String(error)),
    };
  }
}

export interface LoadedNimiDrawingScene {
  readonly meta: NimiSavedDrawingMeta;
  readonly elements: ReturnType<typeof restoreElements>;
  readonly appState: ReturnType<typeof restoreAppState>;
  readonly files: BinaryFiles;
}

/**
 * Opens a saved `.excalidraw` drawing from Nimi PC managed asset storage.
 */
export async function loadDrawingFromNimiPC(
  meta: NimiSavedDrawingMeta,
  currentAppState: AppState | null = null,
): Promise<NimiStorageActionResult<LoadedNimiDrawingScene>> {
  const guard = await guardNimiRuntime({
    feature: "Open from Nimi PC",
    action: "storage",
  });
  if (!guard.ok) {
    if (isNimiConnectionRequiredResult(guard)) {
      return { ok: false, blocked: guard };
    }
    return {
      ok: false,
      error: new Error("Nimi PC storage unavailable."),
    };
  }

  const op = beginScopedStorageOp(guard.scope);
  if (!op) {
    return { ok: false, blocked: createStaleScopeBlockedResult() };
  }

  try {
    const { text } = await readAssetUtf8(
      guard.scope.client.storage.assets,
      meta.assetPath,
    );
    if (!op.isCurrent()) {
      return { ok: false, blocked: createStaleScopeBlockedResult() };
    }
    const parsed = JSON.parse(text) as {
      type?: unknown;
      elements?: readonly ExcalidrawElement[];
      appState?: Partial<AppState>;
      files?: BinaryFiles;
    };

    if (
      !parsed ||
      typeof parsed !== "object" ||
      !Array.isArray(parsed.elements)
    ) {
      throw new Error(
        `Saved drawing "${meta.title}" is not a valid Excalidraw scene.`,
      );
    }

    const elements = restoreElements(parsed.elements, null, {
      repairBindings: true,
      deleteInvisibleElements: true,
    });
    const appState = restoreAppState(
      {
        ...(parsed.appState ?? {}),
        name: meta.title,
      },
      currentAppState,
    );
    const files: BinaryFiles =
      parsed.files && typeof parsed.files === "object" ? parsed.files : {};

    return {
      ok: true,
      data: {
        meta,
        elements,
        appState,
        files,
      },
    };
  } catch (error) {
    if (!op.isCurrent()) {
      return { ok: false, blocked: createStaleScopeBlockedResult() };
    }
    return {
      ok: false,
      error: error instanceof Error ? error : new Error(String(error)),
    };
  }
}

/**
 * Deletes a saved drawing from Nimi PC managed storage and updates the index.
 */
export async function deleteDrawingFromNimiPC(
  meta: NimiSavedDrawingMeta,
): Promise<NimiStorageActionResult<readonly NimiSavedDrawingMeta[]>> {
  const guard = await guardNimiRuntime({
    feature: "Delete Nimi PC Drawing",
    action: "storage",
  });
  if (!guard.ok) {
    if (isNimiConnectionRequiredResult(guard)) {
      return { ok: false, blocked: guard };
    }
    return {
      ok: false,
      error: new Error("Nimi PC storage unavailable."),
    };
  }

  const op = beginScopedStorageOp(guard.scope);
  if (!op) {
    return { ok: false, blocked: createStaleScopeBlockedResult() };
  }

  const storage = guard.scope.client.storage;
  try {
    try {
      await storage.assets.remove(meta.assetPath);
    } catch (error) {
      if (!op.isCurrent()) {
        return { ok: false, blocked: createStaleScopeBlockedResult() };
      }
      if (!isNimiStorageNotFoundError(error)) {
        throw error;
      }
    }
    if (!op.isCurrent()) {
      return { ok: false, blocked: createStaleScopeBlockedResult() };
    }
    const existingList = await readIndexFromStorage(storage);
    if (!op.isCurrent()) {
      return { ok: false, blocked: createStaleScopeBlockedResult() };
    }
    const nextDrawings = existingList.filter((item) => item.id !== meta.id);
    await writeIndexToStorage(storage, nextDrawings, new Date().toISOString());
    if (!op.isCurrent()) {
      return { ok: false, blocked: createStaleScopeBlockedResult() };
    }
    return { ok: true, data: nextDrawings };
  } catch (error) {
    if (!op.isCurrent()) {
      return { ok: false, blocked: createStaleScopeBlockedResult() };
    }
    return {
      ok: false,
      error: error instanceof Error ? error : new Error(String(error)),
    };
  }
}

/**
 * Applies a loaded Nimi PC drawing into the active Excalidraw instance.
 */
export function applyLoadedNimiDrawing(
  excalidrawAPI: ExcalidrawImperativeAPI,
  loaded: LoadedNimiDrawingScene,
): void {
  const fileValues = Object.values(loaded.files);
  if (fileValues.length > 0) {
    excalidrawAPI.addFiles(fileValues);
  }
  excalidrawAPI.updateScene({
    elements: loaded.elements,
    appState: {
      ...loaded.appState,
      name: loaded.meta.title,
    },
  });
  if (loaded.elements.length > 0) {
    excalidrawAPI.setViewport({
      target: loaded.elements,
      fit: "scale-down",
      animation: false,
    });
  }
}
