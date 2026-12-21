import { CaptureUpdateAction } from "@excalidraw/excalidraw";
import { afterEach, describe, expect, it, vi } from "vitest";

import { NIMI_CONNECTION_REQUIRED_REASON_CODE } from "@nimiplatform/app-shell";

import type { ExcalidrawElement } from "@excalidraw/element/types";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

import {
  buildIllustrationSpec,
  insertIllustrationOnCanvas,
  resolveIllustrationSpec,
  runNimiCanvasIllustration,
  UnsupportedIllustrationConstraintError,
} from "../../nimi/illustration-ai";

import { nimiActiveTasks, setNimiRuntimeOverride } from "../../nimi/runtime";

import type { NimiAppScope } from "@nimiplatform/app-shell";
import type { NimiAIConfigSnapshot } from "@nimiplatform/sdk/ai";
import type {
  NimiLocalAppScenarioJob,
  NimiLocalAppScenarioJobEvent,
} from "@nimiplatform/sdk/app";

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

  it("builds a local-SD-compatible spec by default and adapts geometry from capabilityProfile", () => {
    const defaultSpec = buildIllustrationSpec({
      prompt: "A friendly cat architect",
      styleId: "hand-drawn",
      aspectRatio: "16:9",
    });
    expect(defaultSpec.type).toBe("image-generate");
    expect(defaultSpec.size).toBe("1344x768");
    expect(defaultSpec.aspectRatio).toBe("");
    expect(defaultSpec.quality).toBe("");
    expect(defaultSpec.style).toBe("");
    expect(defaultSpec.negativePrompt).toBe("");
    expect(defaultSpec.prompt).toContain("A friendly cat architect");
    expect(defaultSpec.prompt).toContain("hand-drawn ink sketch");

    const localSdSnapshot = {
      revision: "local-sd-1",
      effectiveSelections: [
        {
          capabilityContract: "image.generate",
          resource: {
            oneofKind: "local",
            local: {
              capabilityProfile: {
                detail: {
                  oneofKind: "image",
                  image: {
                    supportedSizes: [],
                    supportedAspectRatios: [],
                    supportsNegativePrompt: true,
                  },
                },
              },
            },
          },
        },
      ],
    } as unknown as NimiAIConfigSnapshot;

    const localSdSpec = buildIllustrationSpec({
      prompt: "A friendly cat architect",
      styleId: "hand-drawn",
      aspectRatio: "3:4",
      configSnapshot: localSdSnapshot,
    });
    expect(localSdSpec.size).toBe("896x1152");
    expect(localSdSpec.aspectRatio).toBe("");
    expect(localSdSpec.quality).toBe("");
    expect(localSdSpec.style).toBe("");
    expect(localSdSpec.negativePrompt).toContain("blurry");

    const cloudGeminiSnapshot = {
      revision: "gemini-1",
      effectiveSelections: [
        {
          capabilityContract: "image.generate",
          resource: {
            oneofKind: "cloud",
            cloud: {
              target: {
                capabilityProfile: {
                  detail: {
                    oneofKind: "image",
                    image: {
                      supportedSizes: ["1K", "2K", "4K"],
                      supportedAspectRatios: [
                        "1:1",
                        "16:9",
                        "9:16",
                        "4:3",
                        "3:4",
                      ],
                      supportsNegativePrompt: false,
                    },
                  },
                },
              },
            },
          },
        },
      ],
    } as unknown as NimiAIConfigSnapshot;

    const geminiSpec = buildIllustrationSpec({
      prompt: "A friendly cat architect",
      styleId: "flat-vector",
      aspectRatio: "16:9",
      configSnapshot: cloudGeminiSnapshot,
    });
    expect(geminiSpec.aspectRatio).toBe("16:9");
    expect(geminiSpec.size).toBe("");
    expect(geminiSpec.quality).toBe("");
    expect(geminiSpec.style).toBe("");
    expect(geminiSpec.negativePrompt).toBe("");

    const cloudPixelSnapshot = {
      revision: "pixel-1",
      effectiveSelections: [
        {
          capabilityContract: "image.generate",
          capabilityProfile: {
            detail: {
              oneofKind: "image",
              image: {
                supportedSizes: ["1024x1024", "1536x1024", "1024x1536"],
                supportedAspectRatios: [],
                supportsNegativePrompt: false,
              },
            },
          },
        },
      ],
    } as unknown as NimiAIConfigSnapshot;

    const pixelSpec = buildIllustrationSpec({
      prompt: "A friendly cat architect",
      styleId: "isometric",
      aspectRatio: "16:9",
      configSnapshot: cloudPixelSnapshot,
    });
    expect(pixelSpec.size).toBe("1536x1024");
    expect(pixelSpec.aspectRatio).toBe("");
    expect(pixelSpec.quality).toBe("");
    expect(pixelSpec.style).toBe("");
  });

  it("reads aiConfig capabilityProfile for local SD and cloud Gemini slots during runNimiCanvasIllustration", async () => {
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const localSdSnapshot = {
      revision: "local-sd-1",
      effectiveSelections: [
        {
          capabilityContract: "image.generate",
          resource: {
            oneofKind: "local",
            local: {
              capabilityProfile: {
                detail: {
                  oneofKind: "image",
                  image: {
                    supportedSizes: [],
                    supportedAspectRatios: [],
                    supportsNegativePrompt: false,
                  },
                },
              },
            },
          },
        },
      ],
    } as unknown as NimiAIConfigSnapshot;
    const cloudGeminiSnapshot = {
      revision: "gemini-1",
      effectiveSelections: [
        {
          capabilityContract: "image.generate",
          resource: {
            oneofKind: "cloud",
            cloud: {
              target: {
                capabilityProfile: {
                  detail: {
                    oneofKind: "image",
                    image: {
                      supportedSizes: ["1K", "2K", "4K"],
                      supportedAspectRatios: ["1:1", "16:9", "4:3", "3:4"],
                      supportsNegativePrompt: false,
                    },
                  },
                },
              },
            },
          },
        },
      ],
    } as unknown as NimiAIConfigSnapshot;

    const aiConfigGetSpy = vi
      .fn()
      .mockResolvedValueOnce(localSdSnapshot)
      .mockResolvedValueOnce(cloudGeminiSnapshot);
    const submitSpy = vi.fn(async () => ({
      job: createJob({
        status: "completed",
        progressPercent: 100,
        artifacts: [
          {
            artifactRole: "primary",
            artifactId: "art-img-1",
            mimeType: "image/png",
            bytes: pngBytes,
            sizeBytes: pngBytes.byteLength,
            sha256: "sha256:1",
            durationMs: 0,
            width: 1344,
            height: 768,
            sampleRateHz: 0,
            channels: 0,
          },
        ],
      }),
    }));

    const scope = {
      viewKey: "acct-profile",
      signal: new AbortController().signal,
      features: {
        modelSettings: true,
        localAgents: false,
        agentManagement: false,
      },
      client: {
        aiConfig: { get: aiConfigGetSpy },
        ai: {
          scenarioJobs: {
            submit: submitSpy,
            subscribe: vi.fn(),
            get: vi.fn(),
            cancel: vi.fn(),
          },
          artifacts: { read: vi.fn() },
        },
      },
    } as unknown as NimiAppScope;

    setNimiRuntimeOverride(async () => ({ ok: true, scope }));

    const localResult = await runNimiCanvasIllustration({
      prompt: "Whiteboard flowchart sketch",
      styleId: "hand-drawn",
      aspectRatio: "16:9",
    });
    expect(localResult.ok).toBe(true);
    expect(aiConfigGetSpy).toHaveBeenNthCalledWith(1, {
      slotId: "illustration",
    });
    expect(submitSpy).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        type: "image-generate",
        size: "1344x768",
        aspectRatio: "",
        quality: "",
        style: "",
        negativePrompt: "",
      }),
      expect.objectContaining({ selection: { slotId: "illustration" } }),
    );

    const cloudResult = await runNimiCanvasIllustration({
      prompt: "Whiteboard flowchart sketch",
      styleId: "watercolor",
      aspectRatio: "4:3",
    });
    expect(cloudResult.ok).toBe(true);
    expect(aiConfigGetSpy).toHaveBeenNthCalledWith(2, {
      slotId: "illustration",
    });
    expect(submitSpy).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        type: "image-generate",
        size: "",
        aspectRatio: "4:3",
        quality: "",
        style: "",
        negativePrompt: "",
      }),
      expect.objectContaining({ selection: { slotId: "illustration" } }),
    );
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
      features: {
        modelSettings: true,
        localAgents: false,
        agentManagement: false,
      },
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
    expect(result.image.dataUrl.startsWith("data:image/png;base64,")).toBe(
      true,
    );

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
    const cancelJobSpy = vi.fn(async () => ({
      job: createJob({ status: "canceled" }),
    }));
    const cancelSubSpy = vi.fn(async () => undefined);

    const scope = {
      viewKey: "acct-cancel",
      signal: new AbortController().signal,
      features: {
        modelSettings: true,
        localAgents: false,
        agentManagement: false,
      },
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

  it("rejects unsupported aspect ratios and sizes clearly without silently dropping parameters or switching models", async () => {
    const restrictedRatioSnapshot = {
      revision: "ratio-restricted-1",
      effectiveSelections: [
        {
          capabilityContract: "image.generate",
          resource: {
            oneofKind: "cloud",
            cloud: {
              target: {
                capabilityProfile: {
                  detail: {
                    oneofKind: "image",
                    image: {
                      supportedSizes: ["1K", "2K"],
                      supportedAspectRatios: ["1:1", "4:3"],
                      supportsNegativePrompt: false,
                    },
                  },
                },
              },
            },
          },
        },
      ],
    } as unknown as NimiAIConfigSnapshot;

    const ratioResolved = resolveIllustrationSpec({
      prompt: "Wide architecture diagram",
      styleId: "hand-drawn",
      aspectRatio: "16:9",
      configSnapshot: restrictedRatioSnapshot,
    });
    expect(ratioResolved.ok).toBe(false);
    if (!ratioResolved.ok) {
      expect(ratioResolved.error).toBeInstanceOf(
        UnsupportedIllustrationConstraintError,
      );
      expect(ratioResolved.error.message).toContain("16:9");
      expect(ratioResolved.error.message).toContain("1:1, 4:3");
    }
    expect(() =>
      buildIllustrationSpec({
        prompt: "Wide architecture diagram",
        styleId: "hand-drawn",
        aspectRatio: "16:9",
        configSnapshot: restrictedRatioSnapshot,
      }),
    ).toThrow(UnsupportedIllustrationConstraintError);

    const squareOnlySnapshot = {
      revision: "square-only-1",
      effectiveSelections: [
        {
          capabilityContract: "image.generate",
          capabilityProfile: {
            detail: {
              oneofKind: "image",
              image: {
                supportedSizes: ["1024x1024"],
                supportedAspectRatios: [],
                supportsNegativePrompt: false,
              },
            },
          },
        },
      ],
    } as unknown as NimiAIConfigSnapshot;

    const squareWide = resolveIllustrationSpec({
      prompt: "Panoramic landscape",
      styleId: "watercolor",
      aspectRatio: "16:9",
      configSnapshot: squareOnlySnapshot,
    });
    expect(squareWide.ok).toBe(false);
    if (!squareWide.ok) {
      expect(squareWide.error.message).toContain("16:9");
      expect(squareWide.error.message).toContain("1024x1024");
    }

    const squarePortrait = resolveIllustrationSpec({
      prompt: "Tall diagram",
      styleId: "isometric",
      aspectRatio: "3:4",
      configSnapshot: squareOnlySnapshot,
    });
    expect(squarePortrait.ok).toBe(false);

    const nonPixelOnlySnapshot = {
      revision: "tier-only-1",
      effectiveSelections: [
        {
          capabilityContract: "image.generate",
          capabilityProfile: {
            detail: {
              oneofKind: "image",
              image: {
                supportedSizes: ["1K", "2K"],
                supportedAspectRatios: [],
                supportsNegativePrompt: false,
              },
            },
          },
        },
      ],
    } as unknown as NimiAIConfigSnapshot;

    const nonPixelWide = resolveIllustrationSpec({
      prompt: "Banner illustration",
      styleId: "flat-vector",
      aspectRatio: "16:9",
      configSnapshot: nonPixelOnlySnapshot,
    });
    expect(nonPixelWide.ok).toBe(false);
    if (!nonPixelWide.ok) {
      expect(nonPixelWide.error.message).toContain("16:9");
      expect(nonPixelWide.error.message).toContain("1K, 2K");
    }

    // Verify runNimiCanvasIllustration fails before calling scenarioJobs.submit
    const submitSpy = vi.fn();
    const scope = {
      viewKey: "acct-unsupported",
      signal: new AbortController().signal,
      features: {
        modelSettings: true,
        localAgents: false,
        agentManagement: false,
      },
      client: {
        aiConfig: { get: vi.fn(async () => squareOnlySnapshot) },
        ai: {
          scenarioJobs: {
            submit: submitSpy,
            subscribe: vi.fn(),
            get: vi.fn(),
            cancel: vi.fn(),
          },
          artifacts: { read: vi.fn() },
        },
      },
    } as unknown as NimiAppScope;

    setNimiRuntimeOverride(async () => ({ ok: true, scope }));

    const runResult = await runNimiCanvasIllustration({
      prompt: "Widescreen architecture sketch",
      styleId: "hand-drawn",
      aspectRatio: "16:9",
    });

    expect(submitSpy).not.toHaveBeenCalled();
    expect(runResult.ok).toBe(false);
    if (!runResult.ok && "error" in runResult) {
      expect(runResult.error.message).toContain("16:9");
      expect(runResult.error.message).toContain("1024x1024");
    } else {
      throw new Error("Expected unsupported aspect ratio error");
    }
  });

  it("inserts generated illustrations undoably without wiping existing canvas elements", () => {
    const existingRect = {
      id: "existing-rect-1",
      type: "rectangle",
      isDeleted: false,
    } as unknown as ExcalidrawElement;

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
      getSceneElementsIncludingDeleted: () => [existingRect],
    } as unknown as ExcalidrawImperativeAPI;

    const insertedId = insertIllustrationOnCanvas(fakeApi, {
      bytes: new Uint8Array([137, 80, 78, 71]),
      mimeType: "image/png",
      dataUrl: "data:image/png;base64,iVBORw==" as any,
      width: 1024,
      height: 1024,
      artifactId: "art-keep-existing",
    });

    expect(addFiles).toHaveBeenCalledTimes(1);
    expect(updateScene).toHaveBeenCalledWith(
      expect.objectContaining({
        elements: [
          existingRect,
          expect.objectContaining({
            id: insertedId,
            type: "image",
            status: "saved",
          }),
        ],
        appState: {
          selectedElementIds: { [insertedId]: true },
        },
        captureUpdate: CaptureUpdateAction.IMMEDIATELY,
      }),
    );
  });
});
