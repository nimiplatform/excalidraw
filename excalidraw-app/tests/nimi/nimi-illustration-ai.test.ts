import { afterEach, describe, expect, it, vi } from "vitest";

import { NIMI_CONNECTION_REQUIRED_REASON_CODE } from "@nimiplatform/app-shell";

import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import type { NimiAppScope } from "@nimiplatform/app-shell";
import type {
  NimiLocalAppScenarioJob,
  NimiLocalAppScenarioJobEvent,
} from "@nimiplatform/sdk/app";

import {
  buildIllustrationSpec,
  insertIllustrationOnCanvas,
  runNimiCanvasIllustration,
} from "../../nimi/illustration-ai";
import {
  nimiActiveTasks,
  setNimiRuntimeOverride,
} from "../../nimi/runtime";

function createJob(
  overrides: Partial<NimiLocalAppScenarioJob> = {},
): NimiLocalAppScenarioJob {
  return {
    jobId: "job-img-1",
    scenarioType: "image-generate",
    status: "queued",
    progressPercent: 0,
    progressCurrentStep: 0,
    progressTotalSteps: 10,
    reasonCode: "",
    reasonDetail: "",
    artifacts: [],
    traceId: "trace-img-1",
    createdAt: null,
    updatedAt: null,
    ...overrides,
  };
}

describe("Nimi Canvas Illustration (image.generate)", () => {
  afterEach(() => {
    setNimiRuntimeOverride(null);
    nimiActiveTasks.abortAll();
    vi.clearAllMocks();
  });

  it("builds a valid NimiLocalAppImageGenerateSpec", () => {
    const spec = buildIllustrationSpec({
      prompt: "A friendly cat architect",
      styleId: "hand-drawn",
      aspectRatio: "16:9",
    });
    expect(spec.type).toBe("image-generate");
    expect(spec.aspectRatio).toBe("16:9");
    expect(spec.size).toBe("1344x768");
    expect(spec.style).toBe("sketch");
    expect(spec.prompt).toContain("A friendly cat architect");
  });

  it("blocks cleanly when optional illustration slot is unconfigured", async () => {
    const requireSpy = vi.fn(async () => ({
      ok: false as const,
      reason: "slot-unconfigured" as const,
      reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE,
      prompted: true,
      slotId: "illustration",
    }));
    setNimiRuntimeOverride(requireSpy);

    const result = await runNimiCanvasIllustration({
      prompt: "Isometric database cluster",
      styleId: "isometric",
      aspectRatio: "1:1",
    });

    expect(requireSpy).toHaveBeenCalledWith({
      feature: "Generate Canvas Illustration",
      action: "ai",
      slotId: "illustration",
    });
    expect(result.ok).toBe(false);
    if (!result.ok && "blocked" in result) {
      expect(result.blocked.reason).toBe("slot-unconfigured");
    } else {
      throw new Error("Expected blocked result");
    }
  });

  it("submits image-generate job, tracks progress, reads artifact, and places on canvas", async () => {
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const submitSpy = vi.fn(async () => ({
      job: createJob({ status: "submitted", progressPercent: 5 }),
    }));
    const readArtifactSpy = vi.fn(async () => ({
      bytes: pngBytes,
      mimeType: "image/png",
      sizeBytes: pngBytes.byteLength,
    }));

    const subscribeSpy = vi.fn(async () => ({
      async *[Symbol.asyncIterator](): AsyncGenerator<NimiLocalAppScenarioJobEvent> {
        yield {
          eventType: "running",
          sequence: "1",
          traceId: "trace-img-1",
          timestamp: null,
          job: createJob({ status: "running", progressPercent: 55 }),
        };
        yield {
          eventType: "completed",
          sequence: "2",
          traceId: "trace-img-1",
          timestamp: null,
          job: createJob({
            status: "completed",
            progressPercent: 100,
            artifacts: [
              {
                artifactRole: "primary",
                artifactId: "art-img-42",
                mimeType: "image/png",
                bytes: new Uint8Array(), // Force fallback to artifacts.read
                sizeBytes: pngBytes.byteLength,
                sha256: "sha256:abc",
                durationMs: 0,
                width: 1024,
                height: 1024,
                sampleRateHz: 0,
                channels: 0,
              },
            ],
          }),
        };
      },
      cancel: async () => undefined,
    }));

    const scope = {
      viewKey: "acct-img",
      signal: new AbortController().signal,
      features: { modelSettings: true, localAgents: false, agentManagement: false },
      client: {
        ai: {
          scenarioJobs: {
            submit: submitSpy,
            subscribe: subscribeSpy,
            get: vi.fn(),
            cancel: vi.fn(),
          },
          artifacts: {
            read: readArtifactSpy,
          },
        },
      },
    } as unknown as NimiAppScope;

    setNimiRuntimeOverride(async () => ({ ok: true, scope }));

    const progressUpdates: number[] = [];
    const result = await runNimiCanvasIllustration({
      prompt: "Minimalist server rack icon",
      styleId: "whiteboard-icon",
      aspectRatio: "1:1",
      onProgress: (p) => progressUpdates.push(p.progressPercent),
    });

    expect(submitSpy).toHaveBeenCalledWith(
      expect.objectContaining({ type: "image-generate" }),
      expect.objectContaining({ selection: { slotId: "illustration" } }),
    );
    expect(readArtifactSpy).toHaveBeenCalledWith("art-img-42");
    expect(progressUpdates).toEqual([5, 55, 100]);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error("Expected illustration success");
    }
    expect(result.image.dataUrl.startsWith("data:image/png;base64,")).toBe(true);

    // Verify placing onto Excalidraw canvas
    const addFiles = vi.fn();
    const updateScene = vi.fn();
    const fakeApi = {
      addFiles,
      updateScene,
      getAppState: () => ({
        zoom: { value: 1 },
        scrollX: 0,
        scrollY: 0,
        width: 1000,
        height: 800,
      }),
      getSceneElementsIncludingDeleted: () => [],
    } as unknown as ExcalidrawImperativeAPI;

    const insertedId = insertIllustrationOnCanvas(fakeApi, result.image);
    expect(typeof insertedId).toBe("string");
    expect(addFiles).toHaveBeenCalledTimes(1);
    expect(updateScene).toHaveBeenCalledWith(
      expect.objectContaining({
        elements: [
          expect.objectContaining({
            id: insertedId,
            type: "image",
            status: "saved",
          }),
        ],
      }),
    );
  });

  it("cancels an in-flight image-generate scenario job on AbortSignal", async () => {
    const controller = new AbortController();
    const cancelJobSpy = vi.fn(async () => ({ job: createJob({ status: "canceled" }) }));
    const cancelSubSpy = vi.fn(async () => undefined);

    const scope = {
      viewKey: "acct-cancel",
      signal: new AbortController().signal,
      features: { modelSettings: true, localAgents: false, agentManagement: false },
      client: {
        ai: {
          scenarioJobs: {
            submit: async () => ({
              job: createJob({ status: "running", progressPercent: 10 }),
            }),
            subscribe: async () => ({
              async *[Symbol.asyncIterator](): AsyncGenerator<NimiLocalAppScenarioJobEvent> {
                yield {
                  eventType: "running",
                  sequence: "1",
                  traceId: "trace-img-1",
                  timestamp: null,
                  job: createJob({ status: "running", progressPercent: 25 }),
                };
                controller.abort();
                yield {
                  eventType: "running",
                  sequence: "2",
                  traceId: "trace-img-1",
                  timestamp: null,
                  job: createJob({ status: "running", progressPercent: 50 }),
                };
              },
              cancel: cancelSubSpy,
            }),
            cancel: cancelJobSpy,
          },
          artifacts: { read: vi.fn() },
        },
      },
    } as unknown as NimiAppScope;

    setNimiRuntimeOverride(async () => ({ ok: true, scope }));

    const result = await runNimiCanvasIllustration({
      prompt: "Mountain cabin sketch",
      styleId: "watercolor",
      aspectRatio: "4:3",
      signal: controller.signal,
    });

    expect(result.ok).toBe(false);
    expect("cancelled" in result && result.cancelled).toBe(true);
    expect(cancelJobSpy).toHaveBeenCalledWith("job-img-1", "cancelled_by_user");
    expect(cancelSubSpy).toHaveBeenCalled();
    expect(nimiActiveTasks.size).toBe(0);
  });
});
