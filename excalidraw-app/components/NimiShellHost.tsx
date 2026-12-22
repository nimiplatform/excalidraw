import { useEffect, useRef } from "react";

import { NIMI_APP_ID } from "../nimi/runtime";
import {
  abortNimiTasksOnTransientDisconnect,
  clearNimiSessionOnDisconnect,
  handleNimiScopeChange,
} from "../nimi/session-state";

import type {
  NimiShellElement,
  NimiShellEvents,
  NimiShellSurfaceTone,
} from "@nimiplatform/app-shell";

export interface NimiShellHostProps {
  readonly surfaceTone: NimiShellSurfaceTone;
}

/**
 * Observes the document-level `<nimi-shell>` sibling mounted in `index.html`
 * (or renders an empty fallback `<nimi-shell>` in standalone test harnesses).
 * Never calls `requireNimiRuntime` on mount — passive observation only — and
 * preserves active Excalidraw canvas/local working state across transient
 * disconnects while clearing private Nimi PC drawing list caches only on
 * explicit sign-out, revocation, or non-retained disconnect.
 */
export const NimiShellHost = ({ surfaceTone }: NimiShellHostProps) => {
  const shellRef = useRef<NimiShellElement | null>(null);
  const shouldRenderFallbackShellRef = useRef<boolean | null>(null);

  if (shouldRenderFallbackShellRef.current === null) {
    shouldRenderFallbackShellRef.current =
      typeof document === "undefined" ||
      !document.querySelector("body > nimi-shell, nimi-shell");
  }

  useEffect(() => {
    const shell =
      shellRef.current ??
      (typeof document !== "undefined"
        ? (document.querySelector("nimi-shell") as NimiShellElement | null)
        : null);
    if (!shell) {
      return;
    }
    shell.setAttribute("surface-tone", surfaceTone);
  }, [surfaceTone]);

  useEffect(() => {
    const shell =
      shellRef.current ??
      (typeof document !== "undefined"
        ? (document.querySelector("nimi-shell") as NimiShellElement | null)
        : null);
    if (!shell) {
      return;
    }

    const applySnapshot = () => {
      const snapshot = shell.snapshot;
      if (!snapshot) {
        return;
      }
      if (snapshot.revoked || snapshot.identity.status === "signed-out") {
        clearNimiSessionOnDisconnect();
        return;
      }
      const view = snapshot.view;
      if (view?.scope && !view.scope.signal.aborted) {
        void handleNimiScopeChange({
          scope: view.scope,
          viewKey: view.viewKey,
          reason: "connected",
        });
      }
    };

    const onScopeChange = (event: Event) => {
      const detail = (event as NimiShellEvents["nimi:scope-change"]).detail;
      if (detail.scope) {
        const view = shell.snapshot?.view;
        if (
          view?.scope !== detail.scope ||
          (detail.viewKey && detail.viewKey !== view.viewKey)
        ) {
          return;
        }
        applySnapshot();
        return;
      }
      void handleNimiScopeChange(detail);
    };

    const onRevoked = () => {
      clearNimiSessionOnDisconnect();
    };

    const onDisconnected = (event: Event) => {
      const detail = (event as NimiShellEvents["nimi:disconnected"]).detail;
      if (detail?.retained === false) {
        if (!shell.scope) {
          clearNimiSessionOnDisconnect();
        }
        return;
      }
      abortNimiTasksOnTransientDisconnect();
    };

    shell.addEventListener("nimi:ready", applySnapshot);
    shell.addEventListener("nimi:scope-change", onScopeChange);
    shell.addEventListener("nimi:revoked", onRevoked);
    shell.addEventListener("nimi:disconnected", onDisconnected);

    applySnapshot();

    return () => {
      shell.removeEventListener("nimi:ready", applySnapshot);
      shell.removeEventListener("nimi:scope-change", onScopeChange);
      shell.removeEventListener("nimi:revoked", onRevoked);
      shell.removeEventListener("nimi:disconnected", onDisconnected);
    };
  }, []);

  if (!shouldRenderFallbackShellRef.current) {
    return null;
  }

  return (
    <nimi-shell
      ref={shellRef}
      app-id={NIMI_APP_ID}
      access-mode="guest-preview"
      surface-tone={surfaceTone}
    />
  );
};
