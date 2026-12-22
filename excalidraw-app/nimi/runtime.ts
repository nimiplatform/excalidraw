import {
  getNimiShell,
  isNimiConnectionRequiredResult,
  isNimiSlotReady,
  NIMI_CONNECTION_REQUIRED_REASON_CODE,
  requireNimiRuntime,
  waitForNimiShell,
} from "@nimiplatform/app-shell";

import type {
  NimiAppScope,
  NimiRequireRuntimeBlockedResult,
  NimiRequireRuntimeOptions,
  NimiRequireRuntimeReason,
  NimiRequireRuntimeResult,
  NimiShellElement,
} from "@nimiplatform/app-shell";

export const NIMI_APP_ID = "io.github.nimiplatform.excalidraw";
export const NIMI_SLOT_MAIN = "main" as const;
export const NIMI_SLOT_ILLUSTRATION = "illustration" as const;

export type NimiSlotId = typeof NIMI_SLOT_MAIN | typeof NIMI_SLOT_ILLUSTRATION;

export type RequireNimiRuntimeFn = (
  options?: NimiRequireRuntimeOptions,
) => Promise<NimiRequireRuntimeResult>;

let requireRuntimeOverride: RequireNimiRuntimeFn | null = null;
let shellOverride: NimiShellElement | null = null;
let sessionInvalidationEpoch = 0;

/**
 * Monotonic counter incremented whenever the current Nimi scope is
 * disconnected, revoked, cleared, or replaced by a different connection/view.
 */
export function getNimiSessionInvalidationEpoch(): number {
  return sessionInvalidationEpoch;
}

export function bumpNimiSessionInvalidationEpoch(): number {
  sessionInvalidationEpoch += 1;
  return sessionInvalidationEpoch;
}

/**
 * Test seam for injecting a mock `requireNimiRuntime` without mutating global DOM.
 */
export function setNimiRuntimeOverride(fn: RequireNimiRuntimeFn | null): void {
  requireRuntimeOverride = fn;
}

/**
 * Test seam for injecting a mock `<nimi-shell>` reference.
 */
export function setNimiShellOverride(shell: NimiShellElement | null): void {
  shellOverride = shell;
}

export function getActiveNimiShell(): NimiShellElement | null {
  if (shellOverride) {
    return shellOverride;
  }
  return getNimiShell();
}

export function getPassiveNimiScope(): NimiAppScope | null {
  const snapshot = getActiveNimiShell()?.snapshot;
  if (snapshot) {
    if (snapshot.revoked) {
      return null;
    }
    const scope = snapshot.view?.scope ?? null;
    return scope && !scope.signal.aborted ? scope : null;
  }
  const scope = getActiveNimiShell()?.scope ?? null;
  return scope && !scope.signal.aborted ? scope : null;
}

export function isNimiSessionRevoked(): boolean {
  return Boolean(getActiveNimiShell()?.snapshot?.revoked);
}

/**
 * Validates that `scope` is non-aborted and matches the current non-revoked
 * `<nimi-shell>` snapshot view, returning the stable `snapshot.view.viewKey`.
 */
export function resolveAdmittedNimiViewKey(scope: NimiAppScope): string | null {
  if (scope.signal.aborted) {
    return null;
  }
  const snapshot = getActiveNimiShell()?.snapshot;
  if (snapshot) {
    if (snapshot.revoked || snapshot.view?.scope !== scope) {
      return null;
    }
    return snapshot.view.viewKey;
  }
  return requireRuntimeOverride ? scope.viewKey : null;
}

export function isActiveNimiSlotReady(slotId: NimiSlotId): boolean {
  return isNimiSlotReady(getActiveNimiShell()?.getSlotState(slotId));
}

export async function waitForActiveNimiShell(
  timeoutMs = 5000,
): Promise<NimiShellElement | null> {
  if (shellOverride) {
    return shellOverride;
  }
  const existing = getNimiShell();
  if (existing) {
    return existing;
  }
  try {
    return await waitForNimiShell({ timeoutMs });
  } catch {
    return null;
  }
}

export async function guardNimiRuntime(
  options: NimiRequireRuntimeOptions,
): Promise<NimiRequireRuntimeResult> {
  const fn = requireRuntimeOverride ?? requireNimiRuntime;
  return fn(options);
}

export {
  isNimiConnectionRequiredResult,
  isNimiSlotReady,
  NIMI_CONNECTION_REQUIRED_REASON_CODE,
};

export function formatNimiBlockedReason(
  result: NimiRequireRuntimeBlockedResult,
  feature: string,
): string {
  const reason: NimiRequireRuntimeReason = result.reason;
  if (reason === "slot-unconfigured" || reason === "slot-blocked") {
    const slotLabel = result.slotId ?? NIMI_SLOT_MAIN;
    return `Select a model for the "${slotLabel}" slot in Nimi Center to run ${feature}.`;
  }
  if (reason === "revoked") {
    return `Nimi PC access was revoked or paused. Reconnect in Nimi Center to run ${feature}.`;
  }
  return `Connect your Nimi PC in Nimi Center to use ${feature}.`;
}

type ActiveCancelFn = () => void;

/**
 * Tracks all in-flight AI streams and scenario jobs so `nimi:scope-change`
 * (`scope: null`) or `nimi:revoked` immediately cancels every pending call.
 */
class NimiActiveTaskRegistry {
  private readonly tasks = new Set<ActiveCancelFn>();

  register(cancel: ActiveCancelFn): () => void {
    this.tasks.add(cancel);
    return () => {
      this.tasks.delete(cancel);
    };
  }

  abortAll(): void {
    const snapshot = [...this.tasks];
    this.tasks.clear();
    for (const cancel of snapshot) {
      try {
        cancel();
      } catch {
        // Best-effort abort during teardown/revocation.
      }
    }
  }

  get size(): number {
    return this.tasks.size;
  }
}

export const nimiActiveTasks = new NimiActiveTaskRegistry();
