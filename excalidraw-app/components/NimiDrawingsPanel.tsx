import { useState } from "react";

import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

import { useAtom } from "../app-jotai";
import {
  applyLoadedNimiDrawing,
  deleteDrawingFromNimiPC,
  listNimiDrawingsOnDemand,
  loadDrawingFromNimiPC,
  saveDrawingToNimiPC,
  type NimiSavedDrawingMeta,
} from "../nimi/pc-storage";
import {
  dismissGuestDraftImportPrompt,
  nimiSessionAtom,
} from "../nimi/session-state";

import "./NimiSidebarPanels.scss";

function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KiB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

function formatUpdatedAt(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) {
    return iso;
  }
  return parsed.toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export const NimiDrawingsPanel = ({
  excalidrawAPI,
}: {
  excalidrawAPI: ExcalidrawImperativeAPI | null;
}) => {
  const [session, setSession] = useAtom(nimiSessionAtom);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);

  const handleSave = async (asNewCopy: boolean) => {
    if (!excalidrawAPI) {
      return;
    }
    setBusyAction(asNewCopy ? "save-copy" : "save");
    setErrorMessage(null);
    setStatusMessage(null);

    const elements = excalidrawAPI.getSceneElements();
    const appState = excalidrawAPI.getAppState();
    const files = excalidrawAPI.getFiles();

    const result = await saveDrawingToNimiPC({
      title: session.activeDrawingTitle || appState.name || "Untitled Whiteboard",
      existingId: asNewCopy ? null : session.activeDrawingId,
      elements,
      appState,
      files,
    });

    setBusyAction(null);

    if (!result.ok) {
      if ("blocked" in result) {
        // Nimi Center slides out with contextual guidance; stay quiet without error toast.
        return;
      }
      setErrorMessage(result.error.message);
      return;
    }

    setSession((prev) => ({
      ...prev,
      connected: true,
      drawings: result.data.drawings,
      drawingsError: null,
      activeDrawingId: result.data.saved.id,
      activeDrawingTitle: result.data.saved.title,
      lastConfirmedSavedAt: result.data.saved.updatedAt,
      hasUnsavedChanges: false,
      guestDraftImportPromptVisible: false,
    }));
    setStatusMessage(
      `Confirmed saved "${result.data.saved.title}" to Nimi PC.`,
    );
  };

  const handleRefresh = async () => {
    setBusyAction("refresh");
    setErrorMessage(null);
    setStatusMessage(null);

    const result = await listNimiDrawingsOnDemand();
    setBusyAction(null);

    if (!result.ok) {
      if ("blocked" in result) {
        return;
      }
      setErrorMessage(result.error.message);
      return;
    }

    setSession((prev) => ({
      ...prev,
      connected: true,
      drawings: result.data,
      drawingsLoading: false,
      drawingsError: null,
    }));
  };

  const handleOpen = async (meta: NimiSavedDrawingMeta) => {
    if (!excalidrawAPI) {
      return;
    }
    setBusyAction(`open:${meta.id}`);
    setErrorMessage(null);
    setStatusMessage(null);

    const result = await loadDrawingFromNimiPC(
      meta,
      excalidrawAPI.getAppState(),
    );
    setBusyAction(null);

    if (!result.ok) {
      if ("blocked" in result) {
        return;
      }
      setErrorMessage(result.error.message);
      return;
    }

    applyLoadedNimiDrawing(excalidrawAPI, result.data);
    setSession((prev) => ({
      ...prev,
      activeDrawingId: meta.id,
      activeDrawingTitle: meta.title,
      lastConfirmedSavedAt: meta.updatedAt,
      hasUnsavedChanges: false,
      guestDraftImportPromptVisible: false,
    }));
    setStatusMessage(`Opened "${meta.title}" from Nimi PC.`);
  };

  const handleDelete = async (meta: NimiSavedDrawingMeta) => {
    setBusyAction(`delete:${meta.id}`);
    setErrorMessage(null);
    setStatusMessage(null);
    setPendingDeleteId(null);

    const result = await deleteDrawingFromNimiPC(meta);
    setBusyAction(null);

    if (!result.ok) {
      if ("blocked" in result) {
        return;
      }
      setErrorMessage(result.error.message);
      return;
    }

    setSession((prev) => ({
      ...prev,
      drawings: result.data,
      activeDrawingId:
        prev.activeDrawingId === meta.id ? null : prev.activeDrawingId,
      lastConfirmedSavedAt:
        prev.activeDrawingId === meta.id ? null : prev.lastConfirmedSavedAt,
    }));
    setStatusMessage(`Deleted "${meta.title}" from Nimi PC.`);
  };

  return (
    <div className="nimi-panel" data-testid="nimi-drawings-panel">
      <div className="nimi-panel__section">
        <div className="nimi-panel__header">
          <h3 className="nimi-panel__title">Nimi PC Storage</h3>
          <button
            type="button"
            className="nimi-panel__btn nimi-panel__btn--sm"
            onClick={handleRefresh}
            disabled={busyAction !== null}
          >
            {busyAction === "refresh"
              ? "Loading..."
              : session.connected
                ? "Refresh"
                : "Connect Nimi PC"}
          </button>
        </div>

        <p className="nimi-panel__subtitle">
          {session.connected
            ? session.lastConfirmedSavedAt && !session.hasUnsavedChanges
              ? `Confirmed in Nimi PC (${formatUpdatedAt(session.lastConfirmedSavedAt)})`
              : session.activeDrawingId
                ? "Unsaved local edits — click Save to update Nimi PC."
                : "Local canvas draft — not yet saved to Nimi PC."
            : "Guest Preview mode: active edits stay local in your browser until you save to Nimi PC."}
        </p>

        {session.guestDraftImportPromptVisible && session.connected && (
          <div className="nimi-panel__notice">
            <div>
              <strong>Local Guest Draft detected.</strong> Your browser draft
              was kept separate and was not uploaded automatically.
            </div>
            <div className="nimi-panel__row">
              <button
                type="button"
                className="nimi-panel__btn nimi-panel__btn--primary nimi-panel__btn--sm"
                onClick={() => handleSave(true)}
                disabled={busyAction !== null}
              >
                Save Guest Draft to Nimi PC
              </button>
              <button
                type="button"
                className="nimi-panel__btn nimi-panel__btn--sm"
                onClick={dismissGuestDraftImportPrompt}
              >
                Keep Local Only
              </button>
            </div>
          </div>
        )}

        <div className="nimi-panel__field">
          <label className="nimi-panel__label" htmlFor="nimi-drawing-title">
            Drawing Name
          </label>
          <input
            id="nimi-drawing-title"
            type="text"
            className="nimi-panel__input"
            value={session.activeDrawingTitle}
            placeholder="Untitled Whiteboard"
            onChange={(event) =>
              setSession((prev) => ({
                ...prev,
                activeDrawingTitle: event.target.value,
              }))
            }
          />
        </div>

        <div className="nimi-panel__row">
          <button
            type="button"
            className="nimi-panel__btn nimi-panel__btn--primary"
            onClick={() => handleSave(false)}
            disabled={!excalidrawAPI || busyAction !== null}
          >
            {busyAction === "save"
              ? "Saving..."
              : session.activeDrawingId
                ? "Save to Nimi PC"
                : "Save New to Nimi PC"}
          </button>
          {session.activeDrawingId && (
            <button
              type="button"
              className="nimi-panel__btn"
              onClick={() => handleSave(true)}
              disabled={!excalidrawAPI || busyAction !== null}
            >
              {busyAction === "save-copy" ? "Saving..." : "Save Copy"}
            </button>
          )}
        </div>

        {statusMessage && (
          <div className="nimi-panel__notice" role="status">
            {statusMessage}
          </div>
        )}
        {(errorMessage || session.drawingsError) && (
          <div className="nimi-panel__notice nimi-panel__notice--error" role="alert">
            {errorMessage || session.drawingsError}
          </div>
        )}
      </div>

      <div className="nimi-panel__section">
        <div className="nimi-panel__header">
          <h3 className="nimi-panel__title">
            Saved Drawings ({session.drawings.length})
          </h3>
        </div>

        {!session.connected ? (
          <p className="nimi-panel__subtitle">
            Click <strong>Connect Nimi PC</strong> or{" "}
            <strong>Save New to Nimi PC</strong> to access drawings saved on
            your Nimi PC. Local <code>.excalidraw</code>, PNG, and SVG export
            always work offline.
          </p>
        ) : session.drawingsLoading ? (
          <p className="nimi-panel__subtitle">
            Loading drawings from Nimi PC...
          </p>
        ) : session.drawings.length === 0 ? (
          <p className="nimi-panel__subtitle">
            No drawings saved to Nimi PC yet. Name your board above and click{" "}
            <strong>Save New to Nimi PC</strong>.
          </p>
        ) : (
          <div className="nimi-panel__list">
            {session.drawings.map((item) => {
              const isActive = session.activeDrawingId === item.id;
              const isConfirmingDelete = pendingDeleteId === item.id;
              return (
                <div
                  key={item.id}
                  className={`nimi-panel__item ${
                    isActive ? "nimi-panel__item--active" : ""
                  }`}
                >
                  <div className="nimi-panel__item-title">{item.title}</div>
                  <div className="nimi-panel__item-meta">
                    {item.elementCount} elements · {formatBytes(item.sizeBytes)}{" "}
                    · {formatUpdatedAt(item.updatedAt)}
                  </div>
                  <div className="nimi-panel__row">
                    <button
                      type="button"
                      className="nimi-panel__btn nimi-panel__btn--sm"
                      onClick={() => handleOpen(item)}
                      disabled={busyAction !== null}
                    >
                      {busyAction === `open:${item.id}` ? "Opening..." : "Open"}
                    </button>
                    {isConfirmingDelete ? (
                      <>
                        <button
                          type="button"
                          className="nimi-panel__btn nimi-panel__btn--danger nimi-panel__btn--sm"
                          onClick={() => handleDelete(item)}
                          disabled={busyAction !== null}
                        >
                          Confirm Delete
                        </button>
                        <button
                          type="button"
                          className="nimi-panel__btn nimi-panel__btn--sm"
                          onClick={() => setPendingDeleteId(null)}
                        >
                          Cancel
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="nimi-panel__btn nimi-panel__btn--danger nimi-panel__btn--sm"
                        onClick={() => setPendingDeleteId(item.id)}
                        disabled={busyAction !== null}
                      >
                        Delete
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
