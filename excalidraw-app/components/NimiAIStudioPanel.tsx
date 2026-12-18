import {
  CaptureUpdateAction,
  convertToExcalidrawElements,
} from "@excalidraw/excalidraw";
import { useEffect, useRef, useState } from "react";

import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

import {
  ILLUSTRATION_STYLE_PRESETS,
  insertIllustrationOnCanvas,
  runNimiCanvasIllustration,
  type IllustrationAspectRatio,
  type IllustrationProgress,
  type IllustrationStyleId,
} from "../nimi/illustration-ai";
import { NIMI_SLOT_ILLUSTRATION, NIMI_SLOT_MAIN } from "../nimi/runtime";
import { runNimiCanvasExplain } from "../nimi/text-ai";

import "./NimiSidebarPanels.scss";

export const NimiAIStudioPanel = ({
  excalidrawAPI,
}: {
  excalidrawAPI: ExcalidrawImperativeAPI | null;
}) => {
  // Canvas Explainer state
  const [explainQuestion, setExplainQuestion] = useState("");
  const [explainOutput, setExplainOutput] = useState("");
  const [explainRunning, setExplainRunning] = useState(false);
  const [explainError, setExplainError] = useState<string | null>(null);
  const [copiedSummary, setCopiedSummary] = useState(false);
  const explainAbortRef = useRef<AbortController | null>(null);

  // Canvas Illustration state
  const [illustrationPrompt, setIllustrationPrompt] = useState("");
  const [styleId, setStyleId] = useState<IllustrationStyleId>("hand-drawn");
  const [aspectRatio, setAspectRatio] =
    useState<IllustrationAspectRatio>("1:1");
  const [illustrationRunning, setIllustrationRunning] = useState(false);
  const [illustrationProgress, setIllustrationProgress] =
    useState<IllustrationProgress | null>(null);
  const [illustrationError, setIllustrationError] = useState<string | null>(
    null,
  );
  const [illustrationStatus, setIllustrationStatus] = useState<string | null>(
    null,
  );
  const illustrationAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      explainAbortRef.current?.abort();
      illustrationAbortRef.current?.abort();
    };
  }, []);

  const handleOpenTextToDiagram = () => {
    excalidrawAPI?.updateScene({
      appState: {
        openDialog: { name: "ttd", tab: "text-to-diagram" },
      },
    });
  };

  const handleExplainCanvas = async (selectedOnly: boolean) => {
    if (!excalidrawAPI) {
      return;
    }
    const allElements = excalidrawAPI
      .getSceneElements()
      .filter((el) => !el.isDeleted);
    const selectedIds = excalidrawAPI.getAppState().selectedElementIds;
    const targetElements = selectedOnly
      ? allElements.filter((el) => Boolean(selectedIds[el.id]))
      : allElements;

    if (targetElements.length === 0) {
      setExplainError(
        selectedOnly
          ? "Select one or more elements on the canvas first."
          : "Draw or add elements to the canvas before running Canvas Explainer.",
      );
      return;
    }

    explainAbortRef.current?.abort();
    const controller = new AbortController();
    explainAbortRef.current = controller;

    setExplainRunning(true);
    setExplainError(null);
    setExplainOutput("");
    setCopiedSummary(false);

    const result = await runNimiCanvasExplain({
      elements: targetElements,
      selectedOnly,
      question: explainQuestion,
      signal: controller.signal,
      onChunk: (delta) => {
        setExplainOutput((prev) => prev + delta);
      },
    });

    if (explainAbortRef.current === controller) {
      explainAbortRef.current = null;
    }
    setExplainRunning(false);

    if (!result.ok) {
      if ("blocked" in result || "cancelled" in result) {
        return;
      }
      setExplainError(result.error.message);
    }
  };

  const handleStopExplain = () => {
    explainAbortRef.current?.abort();
  };

  const handleCopyExplanation = async () => {
    if (!explainOutput.trim()) {
      return;
    }
    try {
      await navigator.clipboard.writeText(explainOutput);
      setCopiedSummary(true);
      setTimeout(() => setCopiedSummary(false), 1800);
    } catch {
      // Clipboard API unavailable in restricted context.
    }
  };

  const handleAddSummaryNoteToCanvas = () => {
    if (!excalidrawAPI || !explainOutput.trim()) {
      return;
    }
    const appState = excalidrawAPI.getAppState();
    const zoom = appState.zoom?.value || 1;
    const centerX = -appState.scrollX + appState.width / (2 * zoom);
    const centerY = -appState.scrollY + appState.height / (2 * zoom);

    const summaryText = explainOutput.replace(/\*\*/g, "").trim().slice(0, 900);

    const noteElements = convertToExcalidrawElements([
      {
        type: "rectangle",
        x: Math.round(centerX - 210),
        y: Math.round(centerY - 120),
        width: 420,
        height: 240,
        backgroundColor: "#fff9db",
        strokeColor: "#e67700",
        fillStyle: "solid",
        roundness: { type: 3 },
        label: {
          text: summaryText,
          fontSize: 16,
          textAlign: "left",
        },
      },
    ]);

    const existing = excalidrawAPI.getSceneElementsIncludingDeleted();
    const selectedElementIds: Record<string, true> = {};
    for (const el of noteElements) {
      selectedElementIds[el.id] = true;
    }
    excalidrawAPI.updateScene({
      elements: [...existing, ...noteElements],
      appState: { selectedElementIds },
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    });
  };

  const handleGenerateIllustration = async () => {
    if (!excalidrawAPI) {
      return;
    }
    illustrationAbortRef.current?.abort();
    const controller = new AbortController();
    illustrationAbortRef.current = controller;

    setIllustrationRunning(true);
    setIllustrationError(null);
    setIllustrationStatus(null);
    setIllustrationProgress({ status: "submitted", progressPercent: 0 });

    const result = await runNimiCanvasIllustration({
      prompt: illustrationPrompt,
      styleId,
      aspectRatio,
      signal: controller.signal,
      onProgress: (progress) => setIllustrationProgress(progress),
    });

    if (illustrationAbortRef.current === controller) {
      illustrationAbortRef.current = null;
    }
    setIllustrationRunning(false);

    if (!result.ok) {
      setIllustrationProgress(null);
      if ("blocked" in result || "cancelled" in result) {
        return;
      }
      setIllustrationError(result.error.message);
      return;
    }

    insertIllustrationOnCanvas(excalidrawAPI, result.image);
    setIllustrationProgress(null);
    setIllustrationStatus("Placed generated illustration onto your canvas.");
  };

  const handleCancelIllustration = () => {
    illustrationAbortRef.current?.abort();
  };

  const hasSelection = Boolean(
    excalidrawAPI &&
      Object.keys(excalidrawAPI.getAppState().selectedElementIds || {}).length >
        0,
  );

  return (
    <div className="nimi-panel" data-testid="nimi-ai-panel">
      <div className="nimi-panel__section">
        <div className="nimi-panel__header">
          <h3 className="nimi-panel__title">Diagram &amp; Wireframe AI</h3>
          <nimi-model-pill slot-id={NIMI_SLOT_MAIN} />
        </div>
        <p className="nimi-panel__subtitle">
          Generate Mermaid flowcharts or convert drawn Magic Frames into live
          HTML.
        </p>
        <div className="nimi-panel__row">
          <button
            type="button"
            className="nimi-panel__btn nimi-panel__btn--primary"
            onClick={handleOpenTextToDiagram}
            disabled={!excalidrawAPI}
          >
            Open Text to Diagram
          </button>
        </div>
      </div>

      <div className="nimi-panel__section">
        <div className="nimi-panel__header">
          <h3 className="nimi-panel__title">Canvas Explainer</h3>
        </div>
        <p className="nimi-panel__subtitle">
          Summarize shapes, labels, and arrow flows on the current board.
        </p>
        <input
          type="text"
          className="nimi-panel__input"
          value={explainQuestion}
          placeholder="Optional focus (e.g. find missing error paths)"
          onChange={(event) => setExplainQuestion(event.target.value)}
        />
        <div className="nimi-panel__row">
          <button
            type="button"
            className="nimi-panel__btn nimi-panel__btn--primary"
            onClick={() => handleExplainCanvas(false)}
            disabled={!excalidrawAPI || explainRunning}
          >
            {explainRunning ? "Explaining..." : "Explain Canvas"}
          </button>
          {hasSelection && !explainRunning && (
            <button
              type="button"
              className="nimi-panel__btn"
              onClick={() => handleExplainCanvas(true)}
            >
              Explain Selection
            </button>
          )}
          {explainRunning && (
            <button
              type="button"
              className="nimi-panel__btn nimi-panel__btn--danger"
              onClick={handleStopExplain}
            >
              Stop
            </button>
          )}
        </div>

        {explainError && (
          <div
            className="nimi-panel__notice nimi-panel__notice--error"
            role="alert"
          >
            {explainError}
          </div>
        )}

        {explainOutput && (
          <>
            <div className="nimi-panel__output">{explainOutput}</div>
            <div className="nimi-panel__row">
              <button
                type="button"
                className="nimi-panel__btn nimi-panel__btn--sm"
                onClick={handleCopyExplanation}
              >
                {copiedSummary ? "Copied" : "Copy"}
              </button>
              <button
                type="button"
                className="nimi-panel__btn nimi-panel__btn--sm"
                onClick={handleAddSummaryNoteToCanvas}
                disabled={explainRunning}
              >
                Add Note to Canvas
              </button>
            </div>
          </>
        )}
      </div>

      <div className="nimi-panel__section">
        <div className="nimi-panel__header">
          <h3 className="nimi-panel__title">Canvas Illustration</h3>
          <nimi-model-pill slot-id={NIMI_SLOT_ILLUSTRATION} />
        </div>
        <p className="nimi-panel__subtitle">
          Generate sketch illustrations or visual icons and place them directly
          onto the canvas.
        </p>

        <textarea
          className="nimi-panel__textarea"
          value={illustrationPrompt}
          placeholder="Describe an illustration (e.g. friendly robot sketching an architecture diagram on a whiteboard)"
          onChange={(event) => setIllustrationPrompt(event.target.value)}
        />

        <div className="nimi-panel__grid">
          <div className="nimi-panel__field">
            <label
              className="nimi-panel__label"
              htmlFor="nimi-illustration-style"
            >
              Style
            </label>
            <select
              id="nimi-illustration-style"
              className="nimi-panel__select"
              value={styleId}
              onChange={(event) =>
                setStyleId(event.target.value as IllustrationStyleId)
              }
            >
              {ILLUSTRATION_STYLE_PRESETS.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  {preset.label}
                </option>
              ))}
            </select>
          </div>
          <div className="nimi-panel__field">
            <label
              className="nimi-panel__label"
              htmlFor="nimi-illustration-ratio"
            >
              Aspect Ratio
            </label>
            <select
              id="nimi-illustration-ratio"
              className="nimi-panel__select"
              value={aspectRatio}
              onChange={(event) =>
                setAspectRatio(event.target.value as IllustrationAspectRatio)
              }
            >
              <option value="1:1">1:1 Square</option>
              <option value="16:9">16:9 Wide</option>
              <option value="4:3">4:3 Standard</option>
              <option value="3:4">3:4 Portrait</option>
            </select>
          </div>
        </div>

        <div className="nimi-panel__row">
          <button
            type="button"
            className="nimi-panel__btn nimi-panel__btn--primary"
            onClick={handleGenerateIllustration}
            disabled={
              !excalidrawAPI ||
              illustrationRunning ||
              !illustrationPrompt.trim()
            }
          >
            {illustrationRunning
              ? "Generating..."
              : "Generate & Place on Canvas"}
          </button>
          {illustrationRunning && (
            <button
              type="button"
              className="nimi-panel__btn nimi-panel__btn--danger"
              onClick={handleCancelIllustration}
            >
              Cancel
            </button>
          )}
        </div>

        {illustrationProgress && (
          <div>
            <div className="nimi-panel__subtitle">
              Status: {illustrationProgress.status}
              {illustrationProgress.progressPercent > 0
                ? ` (${Math.round(illustrationProgress.progressPercent)}%)`
                : ""}
            </div>
            <div className="nimi-panel__progress">
              <div
                className="nimi-panel__progress-bar"
                style={{
                  width: `${Math.max(
                    12,
                    Math.min(100, illustrationProgress.progressPercent || 15),
                  )}%`,
                }}
              />
            </div>
          </div>
        )}

        {illustrationStatus && (
          <div className="nimi-panel__notice" role="status">
            {illustrationStatus}
          </div>
        )}
        {illustrationError && (
          <div
            className="nimi-panel__notice nimi-panel__notice--error"
            role="alert"
          >
            {illustrationError}
          </div>
        )}
      </div>
    </div>
  );
};
