import { afterEach, describe, expect, it, vi } from "vitest";

import { NIMI_CONNECTION_REQUIRED_REASON_CODE } from "@nimiplatform/app-shell";

import type { NonDeletedExcalidrawElement } from "@excalidraw/element/types";
import type { NimiAppScope } from "@nimiplatform/app-shell";
import type { NimiLocalAppTextTurnEvent } from "@nimiplatform/sdk/app";

import {
  nimiActiveTasks,
  setNimiRuntimeOverride,
} from "../../nimi/runtime";
import {
  createCodeFenceStreamer,
  runNimiCanvasExplain,
  runNimiDiagramToCode,
  runNimiTextToDiagram,
  stripOuterCodeFences,
  summarizeCanvasElements,
} from "../../nimi/text-ai";

vi.mock("@excalidraw/excalidraw", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@excalidraw/excalidraw")>();
  return {
    ...actual,
    exportScene: vi.fn(async () => new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" })),
  };
});

function createMockScope(options: {
  streamTurn?: (input: unknown) => Promise<AsyncIterable<NimiLocalAppTextTurnEvent> & { cancel: () => Promise<void> }>;
  uploadStream?: (input: unknown) => Promise<{ artifactId: string; sizeBytes: number; mimeType: string }>;
  controller?: AbortController;
} = {}): NimiAppScope {
  const controller = options.controller ?? new AbortController();
  return {
    viewKey: "acct-test-1",
    signal: controller.signal,
    features: {
      modelSettings: true,
      localAgents: false,
      agentManagement: false,
    },
    client: {
      ai: {
        text: {
          streamTurn:
            options.streamTurn ??
            (async () => ({
              async *[Symbol.asyncIterator]() {
                yield {
                  type: "delta",
                  sequence: "1",
                  traceId: "trace-1",
                  itemIndex: 0,
                  text: "graph TD\n  A[Start] --> B[End]",
                };
                yield {
                  type: "completed",
                  sequence: "2",
                  traceId: "trace-1",
                  finishReason: "stop",
                };
              },
              cancel: async () => undefined,
            })),
        },
        artifacts: {
          uploadStream:
            options.uploadStream ??
            (async () => ({
              artifactId: "art-wireframe-1",
              sizeBytes: 4,
              mimeType: "image/png",
            })),
        },
      },
    } as unknown as NimiAppScope["client"],
  };
}

describe("Nimi Text AI wiring", () => {
  afterEach(() => {
    setNimiRuntimeOverride(null);
    nimiActiveTasks.abortAll();
    vi.clearAllMocks();
  });

  it("strips outer markdown code fences cleanly for Mermaid and HTML", () => {
    expect(stripOuterCodeFences("```mermaid\ngraph TD\nA-->B\n```")).toBe(
      "graph TD\nA-->B",
    );
    expect(
      stripOuterCodeFences("```html\n<!DOCTYPE html><html></html>\n```"),
    ).toBe("<!DOCTYPE html><html></html>");
    expect(stripOuterCodeFences("graph LR\nX-->Y")).toBe("graph LR\nX-->Y");
  });

  it("streams incrementally while hiding opening/closing code fences", () => {
    const chunks: string[] = [];
    const streamer = createCodeFenceStreamer((chunk) => chunks.push(chunk));
    streamer.push("`");
    streamer.push("``mermaid\n");
    streamer.push("graph TD\n");
    streamer.push("  A --> B\n");
    streamer.push("```");
    const finalText = streamer.finish();
    expect(finalText).toBe("graph TD\n  A --> B");
    expect(chunks.join("")).toBe("graph TD\n  A --> B");
  });

  it("cancels Text-to-Diagram cleanly when requireNimiRuntime blocks (disconnected)", async () => {
    const requireSpy = vi.fn(async () => ({
      ok: false as const,
      reason: "disconnected" as const,
      reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE,
      prompted: true,
      slotId: "main",
    }));
    setNimiRuntimeOverride(requireSpy);

    const result = await runNimiTextToDiagram({
      messages: [{ role: "user", content: "Draw a login flow" }],
    });

    expect(requireSpy).toHaveBeenCalledWith({
      feature: "Text to Diagram",
      action: "ai",
      slotId: "main",
    });
    expect(result.error?.name).toBe("AbortError");
    expect(result.error?.status).toBe(499);
  });

  it("streams Text-to-Diagram Mermaid deltas through Nimi Runtime slot 'main'", async () => {
    const streamTurnSpy = vi.fn(async () => ({
      async *[Symbol.asyncIterator]() {
        yield {
          type: "delta" as const,
          sequence: "1",
          traceId: "t-1",
          itemIndex: 0,
          text: "```mermaid\nflowchart LR\n",
        };
        yield {
          type: "delta" as const,
          sequence: "2",
          traceId: "t-1",
          itemIndex: 0,
          text: '  Client["Browser"] --> API["Gateway"]\n```',
        };
        yield {
          type: "completed" as const,
          sequence: "3",
          traceId: "t-1",
          finishReason: "stop" as const,
        };
      },
      cancel: async () => undefined,
    }));
    const scope = createMockScope({ streamTurn: streamTurnSpy });
    setNimiRuntimeOverride(async () => ({ ok: true, scope }));

    const received: string[] = [];
    const onStreamCreated = vi.fn();

    const result = await runNimiTextToDiagram({
      messages: [{ role: "user", content: "Simple browser to API diagram" }],
      onChunk: (chunk) => received.push(chunk),
      onStreamCreated,
    });

    expect(onStreamCreated).toHaveBeenCalledTimes(1);
    expect(streamTurnSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        selection: { slotId: "main" },
      }),
    );
    expect(result.error).toBeNull();
    expect(result.generatedResponse).toBe(
      'flowchart LR\n  Client["Browser"] --> API["Gateway"]',
    );
    expect(received.join("")).toBe(result.generatedResponse);
  });

  it("cancels in-flight Text-to-Diagram stream on AbortSignal", async () => {
    const cancelSpy = vi.fn(async () => undefined);
    const controller = new AbortController();

    const scope = createMockScope({
      streamTurn: async () => ({
        async *[Symbol.asyncIterator]() {
          yield {
            type: "delta" as const,
            sequence: "1",
            traceId: "t-abort",
            itemIndex: 0,
            text: "graph TD\n",
          };
          controller.abort();
          yield {
            type: "delta" as const,
            sequence: "2",
            traceId: "t-abort",
            itemIndex: 0,
            text: "  A --> B",
          };
        },
        cancel: cancelSpy,
      }),
    });
    setNimiRuntimeOverride(async () => ({ ok: true, scope }));

    const result = await runNimiTextToDiagram({
      messages: [{ role: "user", content: "Abort mid-stream" }],
      signal: controller.signal,
    });

    expect(cancelSpy).toHaveBeenCalled();
    expect(result.error?.name).toBe("AbortError");
    expect(nimiActiveTasks.size).toBe(0);
  });

  it("wires Wireframe-to-Code with artifact upload and falls back to text-only layout if multimodal fails", async () => {
    let callCount = 0;
    const streamTurnSpy = vi.fn(
      async (
        input: any,
      ): Promise<
        AsyncIterable<NimiLocalAppTextTurnEvent> & {
          cancel: () => Promise<void>;
        }
      > => {
      callCount += 1;
      if (callCount === 1) {
        // First call uses multimodal artifact-ref; simulate a text-only model rejecting media.
        expect(input.messages[1].parts).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              type: "artifact-ref",
              artifactId: "art-wireframe-1",
              mediaType: "image/png",
            }),
          ]),
        );
        return {
          async *[Symbol.asyncIterator]() {
            yield {
              type: "failed" as const,
              sequence: "1",
              traceId: "t-mm-fail",
              reasonCode: "UNSUPPORTED_MEDIA_INPUT",
              actionHint: "Model does not support image input",
            };
          },
          cancel: async () => undefined,
        };
      }
      // Second call retries cleanly with text-only structured wireframe summary.
      expect(input.messages[1].parts).toBeUndefined();
      expect(input.messages[1].text).toContain("Sign In");
      return {
        async *[Symbol.asyncIterator]() {
          yield {
            type: "delta" as const,
            sequence: "1",
            traceId: "t-fallback",
            itemIndex: 0,
            text: "<!DOCTYPE html><html><body><button>Sign In</button></body></html>",
          };
          yield {
            type: "completed" as const,
            sequence: "2",
            traceId: "t-fallback",
            finishReason: "stop" as const,
          };
        },
        cancel: async () => undefined,
      };
    });

    const scope = createMockScope({ streamTurn: streamTurnSpy });
    setNimiRuntimeOverride(async () => ({ ok: true, scope }));

    const frame = {
      id: "frame-1",
      type: "magicframe",
      name: "Login Screen",
      x: 0,
      y: 0,
      width: 400,
      height: 300,
      isDeleted: false,
    } as unknown as NonDeletedExcalidrawElement & { type: "magicframe" };

    const btnText = {
      id: "txt-1",
      type: "text",
      text: "Sign In",
      originalText: "Sign In",
      containerId: "rect-1",
      x: 100,
      y: 200,
      width: 80,
      height: 24,
      isDeleted: false,
    } as unknown as NonDeletedExcalidrawElement;

    const btnRect = {
      id: "rect-1",
      type: "rectangle",
      x: 80,
      y: 190,
      width: 120,
      height: 44,
      isDeleted: false,
    } as unknown as NonDeletedExcalidrawElement;

    const partials: string[] = [];
    const output = await runNimiDiagramToCode({
      frame,
      children: [btnRect, btnText],
      appState: { theme: "light", exportWithDarkMode: false } as any,
      files: {},
      onPartial: (html) => partials.push(html),
    });

    expect(streamTurnSpy).toHaveBeenCalledTimes(2);
    expect(output.html).toContain("<button>Sign In</button>");
    expect(partials.length).toBeGreaterThan(0);
  });

  it("returns neutral Nimi PC Required HTML card when Wireframe-to-Code is blocked", async () => {
    setNimiRuntimeOverride(async () => ({
      ok: false,
      reason: "signed-out",
      reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE,
      prompted: true,
      slotId: "main",
    }));

    const frame = {
      id: "frame-2",
      type: "magicframe",
      name: "Card",
      x: 0,
      y: 0,
      width: 300,
      height: 200,
      isDeleted: false,
    } as unknown as NonDeletedExcalidrawElement & { type: "magicframe" };

    const result = await runNimiDiagramToCode({
      frame,
      children: [],
      appState: { theme: "light", exportWithDarkMode: false } as any,
      files: {},
    });

    expect(result.html).toContain("Nimi PC Required");
    expect(result.html).toContain("Wireframe to Code");
  });

  it("summarizes canvas graph connections and streams Canvas Explainer via slot 'main'", async () => {
    const boxA = {
      id: "box-a",
      type: "rectangle",
      x: 10,
      y: 20,
      width: 120,
      height: 60,
      isDeleted: false,
    } as unknown as NonDeletedExcalidrawElement;
    const labelA = {
      id: "lbl-a",
      type: "text",
      text: "Frontend",
      containerId: "box-a",
      x: 20,
      y: 35,
      width: 80,
      height: 20,
      isDeleted: false,
    } as unknown as NonDeletedExcalidrawElement;
    const boxB = {
      id: "box-b",
      type: "rectangle",
      x: 240,
      y: 20,
      width: 120,
      height: 60,
      isDeleted: false,
    } as unknown as NonDeletedExcalidrawElement;
    const labelB = {
      id: "lbl-b",
      type: "text",
      text: "Nimi Runtime",
      containerId: "box-b",
      x: 250,
      y: 35,
      width: 100,
      height: 20,
      isDeleted: false,
    } as unknown as NonDeletedExcalidrawElement;
    const arrow = {
      id: "arr-1",
      type: "arrow",
      x: 130,
      y: 50,
      width: 110,
      height: 0,
      startBinding: { elementId: "box-a" },
      endBinding: { elementId: "box-b" },
      isDeleted: false,
    } as unknown as NonDeletedExcalidrawElement;

    const summary = summarizeCanvasElements([boxA, labelA, boxB, labelB, arrow]);
    expect(summary).toContain('"Frontend" -> "Nimi Runtime"');

    const scope = createMockScope({
      streamTurn: async () => ({
        async *[Symbol.asyncIterator]() {
          yield {
            type: "delta" as const,
            sequence: "1",
            traceId: "t-exp",
            itemIndex: 0,
            text: "**Overview**\nFrontend calls Nimi Runtime.",
          };
          yield {
            type: "completed" as const,
            sequence: "2",
            traceId: "t-exp",
            finishReason: "stop" as const,
          };
        },
        cancel: async () => undefined,
      }),
    });
    setNimiRuntimeOverride(async () => ({ ok: true, scope }));

    const streamed: string[] = [];
    const explainResult = await runNimiCanvasExplain({
      elements: [boxA, labelA, boxB, labelB, arrow],
      onChunk: (delta) => streamed.push(delta),
    });

    expect(explainResult.ok).toBe(true);
    if (explainResult.ok) {
      expect(explainResult.text).toContain("Frontend calls Nimi Runtime.");
    }
    expect(streamed.join("")).toContain("Overview");
  });
});
