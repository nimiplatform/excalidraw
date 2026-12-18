import type { NimiAppScope } from "@nimiplatform/app-shell";

import { appJotaiStore, atom } from "../app-jotai";

import {
  listNimiDrawingsPassive,
  type NimiSavedDrawingMeta,
} from "./pc-storage";
import { nimiActiveTasks } from "./runtime";

export interface NimiSessionState {
  readonly connected: boolean;
  readonly viewKey: string | null;
  readonly drawings: readonly NimiSavedDrawingMeta[];
  readonly drawingsLoading: boolean;
  readonly drawingsError: string | null;
  readonly activeDrawingId: string | null;
  readonly activeDrawingTitle: string;
  readonly lastConfirmedSavedAt: string | null;
  readonly hasUnsavedChanges: boolean;
  /**
   * True when the user already had a non-empty guest canvas draft before
   * connecting Nimi PC, so the UI prompts once explicitly rather than
   * silently uploading or overwriting guest work.
   */
  readonly guestDraftImportPromptVisible: boolean;
}

export const INITIAL_NIMI_SESSION_STATE: NimiSessionState = {
  connected: false,
  viewKey: null,
  drawings: [],
  drawingsLoading: false,
  drawingsError: null,
  activeDrawingId: null,
  activeDrawingTitle: "Untitled Whiteboard",
  lastConfirmedSavedAt: null,
  hasUnsavedChanges: false,
  guestDraftImportPromptVisible: false,
};

export const nimiSessionAtom = atom<NimiSessionState>(
  INITIAL_NIMI_SESSION_STATE,
);

let latestScopeEpoch = 0;

/**
 * Purges every authenticated in-memory cache and aborts all active AI calls.
 * Called on `nimi:scope-change` (`scope: null`), `nimi:revoked`, or account change.
 */
export function clearNimiSessionOnDisconnect(): void {
  latestScopeEpoch += 1;
  nimiActiveTasks.abortAll();
  appJotaiStore.set(nimiSessionAtom, (prev) => ({
    ...INITIAL_NIMI_SESSION_STATE,
    // Keep the local title editable in guest mode, but clear all Nimi PC
    // account-scoped drawing metadata and confirmed save claims.
    activeDrawingTitle: prev.activeDrawingTitle || "Untitled Whiteboard",
    hasUnsavedChanges: prev.activeDrawingId !== null ? true : prev.hasUnsavedChanges,
  }));
}

/**
 * Handles `<nimi-shell>` `nimi:scope-change` events passively without ever
 * opening Nimi Center or merging guest drafts silently.
 */
export async function handleNimiScopeChange(
  scope: NimiAppScope | null,
  viewKey: string | null,
  hasNonEmptyGuestCanvas: () => boolean,
): Promise<void> {
  if (!scope) {
    clearNimiSessionOnDisconnect();
    return;
  }

  const prev = appJotaiStore.get(nimiSessionAtom);
  const switchedAccount =
    prev.viewKey !== null && viewKey !== null && prev.viewKey !== viewKey;

  if (switchedAccount) {
    nimiActiveTasks.abortAll();
  }

  const epoch = ++latestScopeEpoch;
  const shouldPromptGuestImport =
    (!prev.connected || switchedAccount) &&
    prev.activeDrawingId === null &&
    hasNonEmptyGuestCanvas();

  appJotaiStore.set(nimiSessionAtom, (current) => ({
    ...current,
    connected: true,
    viewKey,
    drawings: switchedAccount ? [] : current.drawings,
    drawingsLoading: true,
    drawingsError: null,
    activeDrawingId: switchedAccount ? null : current.activeDrawingId,
    lastConfirmedSavedAt: switchedAccount ? null : current.lastConfirmedSavedAt,
    guestDraftImportPromptVisible: shouldPromptGuestImport
      ? true
      : switchedAccount
        ? false
        : current.guestDraftImportPromptVisible,
  }));

  try {
    const drawings = await listNimiDrawingsPassive(scope);
    if (epoch !== latestScopeEpoch || scope.signal.aborted) {
      return;
    }
    appJotaiStore.set(nimiSessionAtom, (current) => ({
      ...current,
      drawings,
      drawingsLoading: false,
      drawingsError: null,
    }));
  } catch (error) {
    if (epoch !== latestScopeEpoch || scope.signal.aborted) {
      return;
    }
    appJotaiStore.set(nimiSessionAtom, (current) => ({
      ...current,
      drawingsLoading: false,
      drawingsError:
        error instanceof Error
          ? error.message
          : "Unable to load Nimi PC drawings.",
    }));
  }
}

export function markCanvasEdited(): void {
  const current = appJotaiStore.get(nimiSessionAtom);
  if (!current.hasUnsavedChanges) {
    appJotaiStore.set(nimiSessionAtom, {
      ...current,
      hasUnsavedChanges: true,
    });
  }
}

export function dismissGuestDraftImportPrompt(): void {
  appJotaiStore.set(nimiSessionAtom, (current) => ({
    ...current,
    guestDraftImportPromptVisible: false,
  }));
}
