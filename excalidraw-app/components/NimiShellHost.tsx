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

    const onScopeChange = (event: Event) => {
      const detail = (event as NimiShellEvents["nimi:scope-change"]).detail;
      void handleNimiScopeChange({
        scope: detail?.scope ?? null,
        viewKey: detail?.viewKey ?? null,
        retained: detail?.retained,
        reason: detail?.reason,
      });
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

    shell.addEventListener("nimi:scope-change", onScopeChange);
    shell.addEventListener("nimi:revoked", onRevoked);
    shell.addEventListener("nimi:disconnected", onDisconnected);

    // Passive initial check if the host already injected a live scope before
    // this effect mounted (never prompts or opens Nimi Center).
    if (shell.scope) {
      void handleNimiScopeChange({
        scope: shell.scope,
        viewKey: shell.scope.viewKey ?? null,
        retained: true,
        reason: "connected",
      });
    }

    return () => {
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
