import { useEffect, useRef } from "react";

import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import type {
  NimiShellElement,
  NimiShellEvents,
  NimiShellSurfaceTone,
} from "@nimiplatform/app-shell";

import { NIMI_APP_ID } from "../nimi/runtime";
import {
  clearNimiSessionOnDisconnect,
  handleNimiScopeChange,
} from "../nimi/session-state";

export interface NimiShellHostProps {
  readonly surfaceTone: NimiShellSurfaceTone;
  readonly excalidrawAPI: ExcalidrawImperativeAPI | null;
}

/**
 * Mounts `<nimi-shell>` once for the entire Excalidraw application in
 * `guest-preview` mode. Never calls `requireNimiRuntime` on mount — passive
 * observation only — and immediately aborts in-flight AI work and clears
 * private caches on disconnect or revocation.
 */
export const NimiShellHost = ({
  surfaceTone,
  excalidrawAPI,
}: NimiShellHostProps) => {
  const shellRef = useRef<NimiShellElement | null>(null);
  const apiRef = useRef<ExcalidrawImperativeAPI | null>(excalidrawAPI);
  apiRef.current = excalidrawAPI;

  const hasHostMountedShell =
    typeof document !== "undefined" &&
    Boolean(
      document.querySelector("body > nimi-shell") ||
        document.querySelector("nimi-shell"),
    );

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

    const hasNonEmptyGuestCanvas = () => {
      const api = apiRef.current;
      if (!api) {
        return false;
      }
      return api.getSceneElements().some((el) => !el.isDeleted);
    };

    const onScopeChange = (event: Event) => {
      const detail = (event as NimiShellEvents["nimi:scope-change"]).detail;
      void handleNimiScopeChange(
        detail?.scope ?? null,
        detail?.viewKey ?? null,
        hasNonEmptyGuestCanvas,
      );
    };

    const onRevoked = () => {
      clearNimiSessionOnDisconnect();
    };

    const onDisconnected = () => {
      if (!shell.scope) {
        clearNimiSessionOnDisconnect();
      }
    };

    shell.addEventListener("nimi:scope-change", onScopeChange);
    shell.addEventListener("nimi:revoked", onRevoked);
    shell.addEventListener("nimi:disconnected", onDisconnected);

    // Passive initial check if the host already injected a live scope before
    // this effect mounted (never prompts or opens Nimi Center).
    if (shell.scope) {
      void handleNimiScopeChange(
        shell.scope,
        shell.scope.viewKey ?? null,
        hasNonEmptyGuestCanvas,
      );
    }

    return () => {
      shell.removeEventListener("nimi:scope-change", onScopeChange);
      shell.removeEventListener("nimi:revoked", onRevoked);
      shell.removeEventListener("nimi:disconnected", onDisconnected);
    };
  }, [surfaceTone]);

  if (hasHostMountedShell) {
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
