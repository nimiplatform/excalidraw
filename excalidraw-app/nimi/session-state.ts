import { appJotaiStore, atom } from "../app-jotai";

import {
  listNimiDrawingsPassive,
  type NimiSavedDrawingMeta,
} from "./pc-storage";
import {
  bumpNimiSessionInvalidationEpoch,
  isNimiSessionRevoked,
  nimiActiveTasks,
} from "./runtime";

import type {
  NimiAppScope,
  NimiScopeChangeReason,
} from "@nimiplatform/app-shell";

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
};

export const nimiSessionAtom = atom<NimiSessionState>(
  INITIAL_NIMI_SESSION_STATE,
);

let latestScopeEpoch = 0;
let activeScope: NimiAppScope | null = null;

export interface NimiScopeChangeInput {
  readonly scope: NimiAppScope | null;
  readonly viewKey?: string | null;
  readonly retained?: boolean;
  readonly reason?: NimiScopeChangeReason;
}

/**
 * Distinguishes transient disconnects (where user state and session context
 * must be preserved) from explicit sign-out, revocation, or non-retained
 * disconnect transitions (where private in-memory Nimi PC caches should clear).
 */
export function isTransientNimiScopeLoss(detail: {
  readonly retained?: boolean;
  readonly reason?: NimiScopeChangeReason;
}): boolean {
  if (
    detail.reason === "signed-out" ||
    detail.reason === "revoked" ||
    detail.reason === "session-changed"
  ) {
    return false;
  }
  if (detail.retained === true || detail.reason === "transient-disconnect") {
    return true;
  }
  if (detail.retained === false || detail.reason === "manual-disconnect") {
    return false;
  }
  return true;
}

/**
 * Aborts active AI requests during a transient disconnect while preserving
 * all active Excalidraw working state, local drafts, and retained session cache.
 */
export function abortNimiTasksOnTransientDisconnect(): void {
  latestScopeEpoch += 1;
  bumpNimiSessionInvalidationEpoch();
  activeScope = null;
  nimiActiveTasks.abortAll();
  appJotaiStore.set(nimiSessionAtom, (prev) => ({
    ...prev,
    connected: false,
    drawingsLoading: false,
  }));
}

/**
 * Purges in-memory private Nimi PC drawing list caches and aborts active AI
 * calls on explicit sign-out, revocation, or non-retained disconnect.
 * Never clears the active Excalidraw canvas, elements, or browser local storage.
 */
export function clearNimiSessionOnDisconnect(): void {
  latestScopeEpoch += 1;
  bumpNimiSessionInvalidationEpoch();
  activeScope = null;
  nimiActiveTasks.abortAll();
  appJotaiStore.set(nimiSessionAtom, (prev) => ({
    ...INITIAL_NIMI_SESSION_STATE,
    activeDrawingTitle: prev.activeDrawingTitle || "Untitled Whiteboard",
    hasUnsavedChanges:
      prev.activeDrawingId !== null ? true : prev.hasUnsavedChanges,
  }));
}

/**
 * Handles `<nimi-shell>` `nimi:scope-change` events passively without ever
 * opening Nimi Center, showing guest-draft import modals, or wiping canvas work.
 */
export async function handleNimiScopeChange(
  input: NimiScopeChangeInput,
): Promise<void> {
  const { scope, viewKey = null, retained, reason } = input;
  if (!scope) {
    if (isTransientNimiScopeLoss({ retained, reason })) {
      abortNimiTasksOnTransientDisconnect();
    } else {
      clearNimiSessionOnDisconnect();
    }
    return;
  }

  const prev = appJotaiStore.get(nimiSessionAtom);
  const switchedAccount =
    prev.viewKey !== null && viewKey !== null && prev.viewKey !== viewKey;
  const replacedScope = activeScope !== null && activeScope !== scope;

  if (switchedAccount || replacedScope) {
    bumpNimiSessionInvalidationEpoch();
    nimiActiveTasks.abortAll();
  }

  activeScope = scope;
  const epoch = ++latestScopeEpoch;

  appJotaiStore.set(nimiSessionAtom, (current) => ({
    ...current,
    connected: true,
    viewKey,
    drawings: switchedAccount ? [] : current.drawings,
    drawingsLoading: true,
    drawingsError: null,
    activeDrawingId: switchedAccount ? null : current.activeDrawingId,
    lastConfirmedSavedAt: switchedAccount ? null : current.lastConfirmedSavedAt,
    hasUnsavedChanges:
      switchedAccount && current.activeDrawingId !== null
        ? true
        : current.hasUnsavedChanges,
  }));

  try {
    const drawings = await listNimiDrawingsPassive(scope);
    if (
      epoch !== latestScopeEpoch ||
      scope.signal.aborted ||
      isNimiSessionRevoked()
    ) {
      return;
    }
    appJotaiStore.set(nimiSessionAtom, (current) => ({
      ...current,
      drawings,
      drawingsLoading: false,
      drawingsError: null,
    }));
  } catch (error) {
    if (
      epoch !== latestScopeEpoch ||
      scope.signal.aborted ||
      isNimiSessionRevoked()
    ) {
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
