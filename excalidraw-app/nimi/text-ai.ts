import {
  exportScene,
  getNonDeletedElements,
  getTextFromElements,
  THEME,
} from "@excalidraw/excalidraw";
import { RequestError } from "@excalidraw/excalidraw/errors";

import type { NonDeletedExcalidrawElement } from "@excalidraw/element/types";
import type {
  AppState,
  BinaryFiles,
} from "@excalidraw/excalidraw/types";
import type {
  LLMMessage,
  TTTDDialog,
} from "@excalidraw/excalidraw/components/TTDDialog/types";
import type {
  NimiAppScope,
  NimiRequireRuntimeBlockedResult,
} from "@nimiplatform/app-shell";
import type {
  NimiLocalAppTextMessage,
  NimiLocalAppTextTurnInput,
} from "@nimiplatform/sdk/app";

import {
  formatNimiBlockedReason,
  guardNimiRuntime,
  isNimiConnectionRequiredResult,
  nimiActiveTasks,
  NIMI_SLOT_MAIN,
} from "./runtime";

const TEXT_TO_DIAGRAM_SYSTEM_PROMPT = [
  "You are an expert Mermaid diagram generator for Excalidraw.",
  "Convert the user's request into valid, clean Mermaid diagram syntax compatible with @excalidraw/mermaid-to-excalidraw.",
  "Prefer flowchart TD / flowchart LR, sequenceDiagram, or classDiagram depending on what fits best.",
  "Rules:",
  "- Output ONLY raw Mermaid diagram code without markdown code fences, prose explanations, or extra commentary.",
  "- Use simple alphanumeric node IDs and short double-quoted labels when labels contain punctuation or spaces, e.g. A[\"API Gateway\"] --> B[\"Auth Service\"].",
  "- Keep node structure valid, balanced, and readable on a whiteboard canvas.",
].join("\n");

const WIREFRAME_TO_CODE_SYSTEM_PROMPT = [
  "You are an expert UI engineer converting a hand-drawn Excalidraw wireframe into a single self-contained HTML5 document.",
  "Output ONLY raw HTML starting with <!DOCTYPE html> and ending with </html> (no markdown fences or commentary).",
  "Include clean inline CSS (modern layout, crisp typography, responsive cards/buttons/inputs) and minimal vanilla JavaScript so interactive controls work cleanly inside an iframe preview.",
  "Faithfully preserve every heading, button label, form field, list item, navigation element, and approximate layout from the wireframe.",
].join("\n");

const CANVAS_EXPLAINER_SYSTEM_PROMPT = [
  "You are a concise, insightful whiteboard diagram analyst inside Excalidraw.",
  "Explain the user's canvas clearly using short Markdown sections:",
  "1. **Overview** — 1–2 sentences summarizing what the board represents.",
  "2. **Key Components** — bullet list of the major blocks, frames, or groups.",
  "3. **Flows & Relationships** — how arrows/connections link the components (omit if none).",
  "4. **Suggestions** — 2–3 concrete ways to clarify or expand the diagram.",
  "Be accurate to the provided canvas elements and never invent labels that are not present.",
].join("\n");

export interface StreamTextTurnOptions {
  readonly feature: string;
  readonly messages: readonly NimiLocalAppTextMessage[];
  readonly temperature?: number;
  readonly maxTokens?: number;
  readonly signal?: AbortSignal;
  readonly onStreamCreated?: () => void;
  readonly onDelta?: (delta: string) => void;
  readonly scopeOverride?: NimiAppScope;
}

export type StreamTextTurnResult =
  | {
      readonly ok: true;
      readonly text: string;
      readonly finishReason: string;
    }
  | {
      readonly ok: false;
      readonly blocked: NimiRequireRuntimeBlockedResult;
    }
  | {
      readonly ok: false;
      readonly cancelled: true;
      readonly partialText: string;
    }
  | {
      readonly ok: false;
      readonly error: Error;
      readonly partialText: string;
    };

/**
 * Strips leading/trailing triple-backtick code fences (e.g. ```mermaid ... ```
 * or ```html ... ```) from LLM output so downstream Mermaid and HTML parsers
 * receive clean source code.
 */
export function stripOuterCodeFences(raw: string): string {
  let text = raw.trim();
  const openFenceMatch = text.match(/^```[a-zA-Z0-9_-]*[ \t]*\r?\n/);
  if (openFenceMatch) {
    text = text.slice(openFenceMatch[0].length);
  }
  const closeFenceMatch = text.match(/\r?\n```[ \t]*$/);
  if (closeFenceMatch) {
    text = text.slice(0, text.length - closeFenceMatch[0].length);
  }
  return text.trim();
}

/**
 * Incrementally streams text while suppressing an optional leading ```lang\n
 * fence line and trailing ``` fence line.
 */
export function createCodeFenceStreamer(onChunk?: (chunk: string) => void) {
  let raw = "";
  let emitted = "";
  let started = false;

  const computeClean = (source: string, isFinal: boolean): string => {
    let working = source;
    const leadingWhitespace = working.match(/^\s*/)?.[0] ?? "";
    const trimmedStart = working.slice(leadingWhitespace.length);

    if (trimmedStart.startsWith("```")) {
      const newlineIdx = trimmedStart.indexOf("\n");
      if (newlineIdx === -1) {
        return isFinal ? "" : "";
      }
      working = trimmedStart.slice(newlineIdx + 1);
    } else if (!started && trimmedStart.length < 3 && "`".repeat(trimmedStart.length) === trimmedStart) {
      // Might still be receiving opening backticks.
      return "";
    }

    if (isFinal) {
      return working.replace(/\r?\n?```[ \t]*$/, "").trimEnd();
    }

    // Hold back a tiny tail if it looks like the start of a closing fence.
    const trailingFenceStart = working.match(/\r?\n`{0,3}[ \t]*$/);
    if (trailingFenceStart) {
      return working.slice(0, working.length - trailingFenceStart[0].length);
    }
    return working;
  };

  return {
    push(delta: string) {
      raw += delta;
      const nextClean = computeClean(raw, false);
      if (nextClean.length > emitted.length) {
        started = true;
        const diff = nextClean.slice(emitted.length);
        emitted = nextClean;
        onChunk?.(diff);
      }
    },
    finish(): string {
      const finalClean = stripOuterCodeFences(raw);
      if (finalClean.length > emitted.length && finalClean.startsWith(emitted)) {
        const diff = finalClean.slice(emitted.length);
        emitted = finalClean;
        onChunk?.(diff);
      }
      return finalClean;
    },
  };
}

export async function streamNimiTextTurn(
  options: StreamTextTurnOptions,
): Promise<StreamTextTurnResult> {
  let scope: NimiAppScope;
  if (options.scopeOverride) {
    scope = options.scopeOverride;
  } else {
    const guard = await guardNimiRuntime({
      feature: options.feature,
      action: "ai",
      slotId: NIMI_SLOT_MAIN,
    });
    if (!guard.ok) {
      if (isNimiConnectionRequiredResult(guard)) {
        return { ok: false, blocked: guard };
      }
      return {
        ok: false,
        error: new Error("Nimi Runtime unavailable."),
        partialText: "",
      };
    }
    scope = guard.scope;
  }

  if (options.signal?.aborted || scope.signal.aborted) {
    return { ok: false, cancelled: true, partialText: "" };
  }

  const input: NimiLocalAppTextTurnInput = {
    selection: { slotId: NIMI_SLOT_MAIN },
    messages: options.messages,
    ...(options.temperature !== undefined
      ? { temperature: options.temperature }
      : {}),
    ...(options.maxTokens !== undefined
      ? { maxTokens: options.maxTokens }
      : {}),
  };

  let cancelled = false;
  let cancelStream: (() => Promise<void>) | null = null;
  let accumulated = "";

  const triggerCancel = () => {
    cancelled = true;
    void cancelStream?.().catch(() => undefined);
  };

  const unregisterTask = nimiActiveTasks.register(triggerCancel);
  options.signal?.addEventListener("abort", triggerCancel, { once: true });
  scope.signal.addEventListener("abort", triggerCancel, { once: true });

  try {
    const stream = await scope.client.ai.text.streamTurn(input);
    cancelStream = () => stream.cancel();
    options.onStreamCreated?.();

    if (cancelled || options.signal?.aborted || scope.signal.aborted) {
      await stream.cancel().catch(() => undefined);
      return { ok: false, cancelled: true, partialText: accumulated };
    }

    let finishReason = "stop";
    let sawTerminal = false;

    for await (const event of stream) {
      if (cancelled || options.signal?.aborted || scope.signal.aborted) {
        await stream.cancel().catch(() => undefined);
        return { ok: false, cancelled: true, partialText: accumulated };
      }

      if (event.type === "delta" && event.text) {
        accumulated += event.text;
        options.onDelta?.(event.text);
      } else if (event.type === "completed") {
        finishReason = event.finishReason;
        sawTerminal = true;
        break;
      } else if (event.type === "failed") {
        sawTerminal = true;
        const message = event.actionHint
          ? `${event.reasonCode}: ${event.actionHint}`
          : `Nimi AI failed (${event.reasonCode})`;
        return {
          ok: false,
          error: new Error(message),
          partialText: accumulated,
        };
      }
    }

    if (cancelled || options.signal?.aborted || scope.signal.aborted) {
      return { ok: false, cancelled: true, partialText: accumulated };
    }

    if (!sawTerminal && !accumulated.trim()) {
      return {
        ok: false,
        error: new Error(
          "Nimi Runtime stream ended without a completion event.",
        ),
        partialText: accumulated,
      };
    }

    return {
      ok: true,
      text: accumulated,
      finishReason,
    };
  } catch (error) {
    if (cancelled || options.signal?.aborted || scope.signal.aborted) {
      return { ok: false, cancelled: true, partialText: accumulated };
    }
    return {
      ok: false,
      error: error instanceof Error ? error : new Error(String(error)),
      partialText: accumulated,
    };
  } finally {
    unregisterTask();
    options.signal?.removeEventListener("abort", triggerCancel);
    scope.signal.removeEventListener("abort", triggerCancel);
  }
}

function createAbortRequestError(): RequestError {
  const err = new RequestError({ message: "Aborted", status: 499 });
  err.name = "AbortError";
  return err;
}

/**
 * Wires Excalidraw's built-in Text-to-Diagram dialog directly to Nimi Runtime
 * (`slotId: "main"`, `text.generate`).
 */
export async function runNimiTextToDiagram(
  props: TTTDDialog.OnTextSubmitProps,
): Promise<TTTDDialog.OnTextSubmitRetValue> {
  const { messages, onChunk, onStreamCreated, signal } = props;

  const nimiMessages: NimiLocalAppTextMessage[] = [
    { role: "system", text: TEXT_TO_DIAGRAM_SYSTEM_PROMPT },
    ...messages
      .filter((msg: LLMMessage) => msg.content.trim().length > 0)
      .map((msg: LLMMessage) => ({
        role: msg.role,
        text: msg.content,
      })),
  ];

  const streamer = createCodeFenceStreamer(onChunk);

  const result = await streamNimiTextTurn({
    feature: "Text to Diagram",
    messages: nimiMessages,
    temperature: 0.2,
    signal,
    onStreamCreated,
    onDelta: (delta) => streamer.push(delta),
  });

  if (!result.ok) {
    if ("blocked" in result || "cancelled" in result) {
      // Returning an AbortError lets Excalidraw's useTextGeneration stop cleanly
      // without showing a redundant error alert while Nimi Center handles login/slot setup.
      return {
        error: createAbortRequestError(),
      };
    }
    return {
      error: new RequestError({
        message: result.error.message || "Diagram generation failed.",
        status: 500,
      }),
    };
  }

  const cleaned = streamer.finish();
  if (!cleaned) {
    return {
      error: new RequestError({
        message: "The model returned an empty Mermaid diagram.",
        status: 500,
      }),
    };
  }

  return {
    generatedResponse: cleaned,
    error: null,
  };
}

/**
 * Produces a concise structured text summary of Excalidraw elements (shapes,
 * bound labels, frames, and directed arrows) usable by both Canvas Explainer
 * and text-only Wireframe-to-Code fallback.
 */
export function summarizeCanvasElements(
  elements: readonly NonDeletedExcalidrawElement[],
  origin?: { x: number; y: number; width: number; height: number },
): string {
  const nonDeleted = elements.filter((el) => !el.isDeleted);
  if (nonDeleted.length === 0) {
    return "The canvas is currently empty.";
  }

  const byId = new Map<string, NonDeletedExcalidrawElement>();
  const boundTextByContainer = new Map<string, string[]>();
  const frameNameById = new Map<string, string>();

  for (const el of nonDeleted) {
    byId.set(el.id, el);
    if (el.type === "frame" || el.type === "magicframe") {
      frameNameById.set(el.id, el.name || `Frame (${el.id.slice(0, 6)})`);
    }
    if (el.type === "text" && el.containerId) {
      const list = boundTextByContainer.get(el.containerId) ?? [];
      if (el.text.trim()) {
        list.push(el.text.trim());
      }
      boundTextByContainer.set(el.containerId, list);
    }
  }

  const labelFor = (el: NonDeletedExcalidrawElement): string => {
    if (el.type === "text") {
      return el.text.trim() || "(empty text)";
    }
    const bound = boundTextByContainer.get(el.id);
    if (bound && bound.length > 0) {
      return bound.join(" / ");
    }
    if ((el.type === "frame" || el.type === "magicframe") && el.name) {
      return el.name;
    }
    return `${el.type}#${el.id.slice(0, 5)}`;
  };

  const lines: string[] = [];
  if (origin) {
    lines.push(
      `Frame bounds: width=${Math.round(origin.width)}, height=${Math.round(origin.height)}`,
    );
  }
  lines.push(`Total elements: ${nonDeleted.length}`);

  const shapes: string[] = [];
  const standaloneTexts: string[] = [];
  const connections: string[] = [];
  const frames: string[] = [];

  for (const el of nonDeleted) {
    const relX = origin ? Math.round(el.x - origin.x) : Math.round(el.x);
    const relY = origin ? Math.round(el.y - origin.y) : Math.round(el.y);
    const size = `${Math.round(el.width)}x${Math.round(el.height)}`;
    const frameTag =
      el.frameId && frameNameById.has(el.frameId)
        ? ` [in ${frameNameById.get(el.frameId)}]`
        : "";

    if (el.type === "frame" || el.type === "magicframe") {
      frames.push(`- ${el.type}: "${el.name || "Untitled Frame"}" at (${relX},${relY}) ${size}`);
    } else if (el.type === "text") {
      if (!el.containerId && el.text.trim()) {
        standaloneTexts.push(
          `- text at (${relX},${relY}): "${el.text.trim().replace(/\s+/g, " ")}"${frameTag}`,
        );
      }
    } else if (el.type === "arrow" || el.type === "line") {
      const startId = el.startBinding?.elementId;
      const endId = el.endBinding?.elementId;
      const startEl = startId ? byId.get(startId) : undefined;
      const endEl = endId ? byId.get(endId) : undefined;
      const edgeLabel = boundTextByContainer.get(el.id)?.join(" / ");
      if (startEl || endEl) {
        const from = startEl ? `"${labelFor(startEl)}"` : "(open start)";
        const to = endEl ? `"${labelFor(endEl)}"` : "(open end)";
        connections.push(
          `- ${from} -> ${to}${edgeLabel ? ` [label: "${edgeLabel}"]` : ""}`,
        );
      } else if (edgeLabel) {
        connections.push(`- ${el.type} labeled "${edgeLabel}"`);
      }
    } else {
      const text = boundTextByContainer.get(el.id)?.join(" / ");
      shapes.push(
        `- ${el.type} at (${relX},${relY}) ${size}${
          text ? `: "${text.replace(/\s+/g, " ")}"` : ""
        }${frameTag}`,
      );
    }
  }

  if (frames.length > 0) {
    lines.push("", "Frames:", ...frames.slice(0, 30));
  }
  if (shapes.length > 0) {
    lines.push("", "Shapes & Containers:", ...shapes.slice(0, 80));
  }
  if (standaloneTexts.length > 0) {
    lines.push("", "Standalone Text Labels:", ...standaloneTexts.slice(0, 60));
  }
  if (connections.length > 0) {
    lines.push("", "Connections / Arrows:", ...connections.slice(0, 80));
  }

  return lines.join("\n");
}

async function blobToUint8Array(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === "function") {
    return new Uint8Array(await blob.arrayBuffer());
  }
  if (typeof Response !== "undefined") {
    return new Uint8Array(await new Response(blob).arrayBuffer());
  }
  return new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      resolve(
        reader.result instanceof ArrayBuffer
          ? new Uint8Array(reader.result)
          : new Uint8Array(),
      );
    };
    reader.onerror = () => reject(reader.error ?? new Error("Blob read failed"));
    reader.readAsArrayBuffer(blob);
  });
}

function renderConnectionRequiredHtml(message: string): string {
  const escaped = message
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <style>
      body {
        margin: 0;
        min-height: 100vh;
        display: flex;
        align-items: center;
        justify-content: center;
        font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        background: #f8fafc;
        color: #1e293b;
        padding: 24px;
        box-sizing: border-box;
      }
      .card {
        max-width: 360px;
        background: #ffffff;
        border: 1px solid #e2e8f0;
        border-radius: 12px;
        padding: 20px 22px;
        text-align: center;
        box-shadow: 0 4px 16px rgba(15, 23, 42, 0.06);
      }
      h2 {
        margin: 0 0 8px;
        font-size: 16px;
        font-weight: 600;
      }
      p {
        margin: 0;
        font-size: 13px;
        line-height: 1.5;
        color: #475569;
      }
    </style>
  </head>
  <body>
    <div class="card">
      <h2>Nimi PC Required</h2>
      <p>${escaped}</p>
    </div>
  </body>
</html>`;
}

/**
 * Wires Excalidraw's built-in Diagram-to-Code (Magic Frame / Wireframe to Code)
 * directly to Nimi Runtime (`slotId: "main"`). Uploads the rendered wireframe
 * PNG as a Nimi artifact when possible, and falls back gracefully to structured
 * wireframe layout text if the configured model does not accept image inputs.
 */
export async function runNimiDiagramToCode(options: {
  readonly frame: NonDeletedExcalidrawElement & { type: "magicframe" };
  readonly children: readonly NonDeletedExcalidrawElement[];
  readonly appState: AppState;
  readonly files: BinaryFiles;
  readonly onPartial?: (html: string) => void;
  readonly signal?: AbortSignal;
}): Promise<{ html: string }> {
  const { frame, children, appState, files, onPartial, signal } = options;

  const guard = await guardNimiRuntime({
    feature: "Wireframe to Code",
    action: "ai",
    slotId: NIMI_SLOT_MAIN,
  });

  if (!guard.ok) {
    const message = isNimiConnectionRequiredResult(guard)
      ? formatNimiBlockedReason(guard, "Wireframe to Code")
      : "Nimi Runtime is unavailable.";
    return {
      html: renderConnectionRequiredHtml(message),
    };
  }

  const scope = guard.scope;
  const nonDeletedChildren = getNonDeletedElements(children);
  const textFromFrameChildren = getTextFromElements(nonDeletedChildren);
  const layoutSummary = summarizeCanvasElements(nonDeletedChildren, {
    x: frame.x,
    y: frame.y,
    width: frame.width,
    height: frame.height,
  });
  const themeLabel = appState.theme === THEME.DARK ? "dark" : "light";

  const textPrompt = [
    `Convert this Excalidraw UI wireframe into a complete, interactive, self-contained HTML page matching a ${themeLabel} theme.`,
    textFromFrameChildren
      ? `Text labels found in the wireframe:\n${textFromFrameChildren}`
      : "",
    `Wireframe structure:\n${layoutSummary}`,
  ]
    .filter(Boolean)
    .join("\n\n");

  let uploadedArtifactId: string | null = null;
  try {
    const blob = await exportScene({
      type: "png",
      data: {
        elements: nonDeletedChildren,
        appState,
        files,
      },
      config: {
        exportingFrame: frame,
        theme: appState.exportWithDarkMode ? THEME.DARK : THEME.LIGHT,
      },
    });
    const pngBytes = await blobToUint8Array(blob);
    if (pngBytes.byteLength > 0) {
      const uploaded = await scope.client.ai.artifacts.uploadStream({
        mimeType: "image/png",
        body: pngBytes,
        signal,
      });
      uploadedArtifactId = uploaded.artifactId;
    }
  } catch {
    // Fall back to text-only structured layout if PNG export or artifact upload fails.
    uploadedArtifactId = null;
  }

  const buildTurn = (withArtifact: boolean): NimiLocalAppTextMessage[] => {
    if (withArtifact && uploadedArtifactId) {
      return [
        { role: "system", text: WIREFRAME_TO_CODE_SYSTEM_PROMPT },
        {
          role: "user",
          text: "",
          parts: [
            { type: "text", text: textPrompt },
            {
              type: "artifact-ref",
              artifactId: uploadedArtifactId,
              mediaType: "image/png",
              displayName: "wireframe.png",
            },
          ],
        },
      ];
    }
    return [
      { role: "system", text: WIREFRAME_TO_CODE_SYSTEM_PROMPT },
      { role: "user", text: textPrompt },
    ];
  };

  let accumulatedHtml = "";
  const emitPartial = (delta: string) => {
    accumulatedHtml += delta;
    onPartial?.(stripOuterCodeFences(accumulatedHtml));
  };

  let result = await streamNimiTextTurn({
    feature: "Wireframe to Code",
    messages: buildTurn(Boolean(uploadedArtifactId)),
    temperature: 0.25,
    signal,
    scopeOverride: scope,
    onDelta: emitPartial,
  });

  // If the configured `main` model is text-only and rejected the image artifact,
  // automatically retry once with the structured wireframe layout text.
  if (!result.ok && "error" in result && uploadedArtifactId && !accumulatedHtml) {
    accumulatedHtml = "";
    result = await streamNimiTextTurn({
      feature: "Wireframe to Code",
      messages: buildTurn(false),
      temperature: 0.25,
      signal,
      scopeOverride: scope,
      onDelta: emitPartial,
    });
  }

  if (!result.ok) {
    if ("cancelled" in result) {
      throw new Error("Wireframe generation cancelled.");
    }
    if ("blocked" in result) {
      return {
        html: renderConnectionRequiredHtml(
          formatNimiBlockedReason(result.blocked, "Wireframe to Code"),
        ),
      };
    }
    throw result.error;
  }

  const cleanedHtml = stripOuterCodeFences(result.text);
  if (!cleanedHtml) {
    throw new Error("Generation failed (empty HTML response).");
  }

  return { html: cleanedHtml };
}

export interface CanvasExplainOptions {
  readonly elements: readonly NonDeletedExcalidrawElement[];
  readonly selectedOnly?: boolean;
  readonly question?: string;
  readonly signal?: AbortSignal;
  readonly onChunk?: (delta: string) => void;
}

export async function runNimiCanvasExplain(
  options: CanvasExplainOptions,
): Promise<StreamTextTurnResult> {
  const summary = summarizeCanvasElements(options.elements);
  const scopeLabel = options.selectedOnly
    ? "selected canvas elements"
    : "entire whiteboard canvas";
  const userText = [
    `Please explain the ${scopeLabel} below.`,
    options.question?.trim()
      ? `Focus especially on this question: ${options.question.trim()}`
      : "",
    summary,
  ]
    .filter(Boolean)
    .join("\n\n");

  return streamNimiTextTurn({
    feature: "Explain Canvas",
    messages: [
      { role: "system", text: CANVAS_EXPLAINER_SYSTEM_PROMPT },
      { role: "user", text: userText },
    ],
    temperature: 0.3,
    signal: options.signal,
    onDelta: options.onChunk,
  });
}
