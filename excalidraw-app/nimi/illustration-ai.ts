import { CaptureUpdateAction } from "@excalidraw/excalidraw";
import { newImageElement } from "@excalidraw/element";

import type { FileId } from "@excalidraw/element/types";
import type {
  BinaryFileData,
  DataURL,
  ExcalidrawImperativeAPI,
} from "@excalidraw/excalidraw/types";

import {
  guardNimiRuntime,
  isNimiConnectionRequiredResult,
  nimiActiveTasks,
  NIMI_SLOT_ILLUSTRATION,
} from "./runtime";

import type { NimiRequireRuntimeBlockedResult } from "@nimiplatform/app-shell";
import type {
  NimiAIConfigSnapshot,
  NimiImageCapabilityProfile,
} from "@nimiplatform/sdk/ai";
import type {
  NimiLocalAppImageGenerateSpec,
  NimiLocalAppScenarioArtifact,
  NimiLocalAppScenarioJob,
} from "@nimiplatform/sdk/app";

export type IllustrationStyleId =
  | "hand-drawn"
  | "whiteboard-icon"
  | "flat-vector"
  | "isometric"
  | "watercolor";

export type IllustrationAspectRatio = "1:1" | "16:9" | "4:3" | "3:4";

export interface IllustrationStylePreset {
  readonly id: IllustrationStyleId;
  readonly label: string;
  readonly styleToken: string;
  readonly promptSuffix: string;
}

export const ILLUSTRATION_STYLE_PRESETS: readonly IllustrationStylePreset[] = [
  {
    id: "hand-drawn",
    label: "Hand-drawn Sketch",
    styleToken: "sketch",
    promptSuffix:
      "clean hand-drawn ink sketch on pure white paper, Excalidraw whiteboard style, crisp outlines, minimal shading, no text",
  },
  {
    id: "whiteboard-icon",
    label: "Diagram Spot Icon",
    styleToken: "minimal",
    promptSuffix:
      "minimalist hand-drawn spot illustration icon on white background, simple bold strokes, subtle pastel accents, no text",
  },
  {
    id: "flat-vector",
    label: "Flat Illustration",
    styleToken: "illustration",
    promptSuffix:
      "clean modern flat vector editorial illustration on clean light background, balanced composition, crisp edges, no text",
  },
  {
    id: "isometric",
    label: "Isometric Concept",
    styleToken: "isometric",
    promptSuffix:
      "clean isometric technical illustration on pure white background, soft colors, crisp geometry, no text",
  },
  {
    id: "watercolor",
    label: "Soft Watercolor",
    styleToken: "watercolor",
    promptSuffix:
      "light ink and watercolor editorial sketch on white paper, airy composition, gentle pastel washes, no text",
  },
];

type AspectOrientation = "square" | "landscape" | "portrait";

const ASPECT_RATIO_DIMENSIONS: Record<
  IllustrationAspectRatio,
  {
    size: string;
    width: number;
    height: number;
    ratio: number;
    orientation: AspectOrientation;
  }
> = {
  "1:1": {
    size: "1024x1024",
    width: 1024,
    height: 1024,
    ratio: 1,
    orientation: "square",
  },
  "16:9": {
    size: "1344x768",
    width: 1344,
    height: 768,
    ratio: 16 / 9,
    orientation: "landscape",
  },
  "4:3": {
    size: "1152x896",
    width: 1152,
    height: 896,
    ratio: 4 / 3,
    orientation: "landscape",
  },
  "3:4": {
    size: "896x1152",
    width: 896,
    height: 1152,
    ratio: 3 / 4,
    orientation: "portrait",
  },
};

const MAX_PIXEL_RATIO_LOG_DIFF = 0.25;

export class UnsupportedIllustrationConstraintError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsupportedIllustrationConstraintError";
  }
}

export interface IllustrationProgress {
  readonly status: NimiLocalAppScenarioJob["status"];
  readonly progressPercent: number;
}

export interface GeneratedCanvasIllustration {
  readonly bytes: Uint8Array;
  readonly mimeType: string;
  readonly dataUrl: DataURL;
  readonly width: number;
  readonly height: number;
  readonly artifactId: string;
}

export type CanvasIllustrationResult =
  | {
      readonly ok: true;
      readonly image: GeneratedCanvasIllustration;
    }
  | {
      readonly ok: false;
      readonly blocked: NimiRequireRuntimeBlockedResult;
    }
  | {
      readonly ok: false;
      readonly cancelled: true;
    }
  | {
      readonly ok: false;
      readonly error: Error;
    };

const PIXEL_SIZE_RE = /^(\d+)x(\d+)$/i;

const DEFAULT_NEGATIVE_PROMPT =
  "blurry, watermark, signature, low resolution, cluttered text, photo frame";

function readImageCapabilityProfile(
  snapshot?: NimiAIConfigSnapshot | null,
): NimiImageCapabilityProfile | null {
  const selections = snapshot?.effectiveSelections ?? [];
  const selection =
    selections.find((item) => item.capabilityContract === "image.generate") ??
    selections[0];
  const profile =
    selection?.capabilityProfile ??
    (selection?.resource?.oneofKind === "local"
      ? selection.resource.local.capabilityProfile
      : selection?.resource?.oneofKind === "cloud"
      ? selection.resource.cloud.target.capabilityProfile
      : selection?.resource?.oneofKind === "external"
      ? selection.resource.external.target.capabilityProfile
      : undefined);
  return profile?.detail?.oneofKind === "image" ? profile.detail.image : null;
}

function getOrientation(width: number, height: number): AspectOrientation {
  if (width === height) {
    return "square";
  }
  return width > height ? "landscape" : "portrait";
}

interface ParsedPixelSize {
  readonly raw: string;
  readonly width: number;
  readonly height: number;
  readonly orientation: AspectOrientation;
}

function parsePixelSizes(
  supportedSizes: readonly string[],
): readonly ParsedPixelSize[] {
  const parsed: ParsedPixelSize[] = [];
  for (const entry of supportedSizes) {
    const trimmed = entry.trim();
    const match = PIXEL_SIZE_RE.exec(trimmed);
    if (!match) {
      continue;
    }
    const width = Number(match[1]);
    const height = Number(match[2]);
    if (
      !Number.isFinite(width) ||
      !Number.isFinite(height) ||
      width <= 0 ||
      height <= 0
    ) {
      continue;
    }
    parsed.push({
      raw: trimmed,
      width,
      height,
      orientation: getOrientation(width, height),
    });
  }
  return parsed;
}

function pickCompatiblePixelSize(
  pixelSizes: readonly ParsedPixelSize[],
  dims: typeof ASPECT_RATIO_DIMENSIONS[IllustrationAspectRatio],
): string {
  const targetArea = dims.width * dims.height;
  let best = "";
  let bestRatioDiff = Number.POSITIVE_INFINITY;
  let bestAreaDiff = Number.POSITIVE_INFINITY;

  for (const candidate of pixelSizes) {
    if (candidate.orientation !== dims.orientation) {
      continue;
    }
    if (candidate.width === dims.width && candidate.height === dims.height) {
      return candidate.raw;
    }
    const ratioDiff = Math.abs(
      Math.log(candidate.width / candidate.height / dims.ratio),
    );
    if (ratioDiff > MAX_PIXEL_RATIO_LOG_DIFF) {
      continue;
    }
    const areaDiff = Math.abs(candidate.width * candidate.height - targetArea);
    if (
      ratioDiff < bestRatioDiff - 1e-6 ||
      (Math.abs(ratioDiff - bestRatioDiff) <= 1e-6 && areaDiff < bestAreaDiff)
    ) {
      best = candidate.raw;
      bestRatioDiff = ratioDiff;
      bestAreaDiff = areaDiff;
    }
  }
  return best;
}

export type ResolvedIllustrationSpecResult =
  | { readonly ok: true; readonly spec: NimiLocalAppImageGenerateSpec }
  | {
      readonly ok: false;
      readonly error: UnsupportedIllustrationConstraintError;
    };

export function resolveIllustrationSpec(input: {
  readonly prompt: string;
  readonly styleId: IllustrationStyleId;
  readonly aspectRatio: IllustrationAspectRatio;
  readonly configSnapshot?: NimiAIConfigSnapshot | null;
}): ResolvedIllustrationSpecResult {
  const preset =
    ILLUSTRATION_STYLE_PRESETS.find((item) => item.id === input.styleId) ??
    ILLUSTRATION_STYLE_PRESETS[0];
  const dims =
    ASPECT_RATIO_DIMENSIONS[input.aspectRatio] ??
    ASPECT_RATIO_DIMENSIONS["1:1"];
  const trimmedPrompt = input.prompt.trim();

  const imageCaps = readImageCapabilityProfile(input.configSnapshot);
  const supportedSizes = (imageCaps?.supportedSizes ?? [])
    .map((entry) => entry.trim())
    .filter(Boolean);
  const supportedAspectRatios = (imageCaps?.supportedAspectRatios ?? [])
    .map((entry) => entry.trim())
    .filter(Boolean);

  let size = "";
  let aspectRatio = "";

  if (
    !imageCaps ||
    (supportedSizes.length === 0 && supportedAspectRatios.length === 0)
  ) {
    size = dims.size;
  } else if (supportedAspectRatios.length > 0) {
    if (!supportedAspectRatios.includes(input.aspectRatio)) {
      return {
        ok: false,
        error: new UnsupportedIllustrationConstraintError(
          `The selected illustration model does not support aspect ratio ${
            input.aspectRatio
          }. Supported aspect ratios: ${supportedAspectRatios.join(
            ", ",
          )}. Choose a supported aspect ratio or select another Canvas Illustration model in Nimi Center.`,
        ),
      };
    }
    aspectRatio = input.aspectRatio;
    size = supportedSizes.includes(dims.size) ? dims.size : "";
  } else {
    const pixelSizes = parsePixelSizes(supportedSizes);
    if (pixelSizes.length > 0) {
      const compatiblePixel = pickCompatiblePixelSize(pixelSizes, dims);
      if (!compatiblePixel) {
        return {
          ok: false,
          error: new UnsupportedIllustrationConstraintError(
            `The selected illustration model does not support aspect ratio ${
              input.aspectRatio
            }. Supported sizes: ${supportedSizes.join(
              ", ",
            )}. Choose a compatible aspect ratio or select another Canvas Illustration model in Nimi Center.`,
          ),
        };
      }
      size = compatiblePixel;
    } else if (input.aspectRatio !== "1:1") {
      return {
        ok: false,
        error: new UnsupportedIllustrationConstraintError(
          `The selected illustration model does not declare support for aspect ratio ${
            input.aspectRatio
          } (supported sizes: ${supportedSizes.join(
            ", ",
          )}). Choose 1:1 or select another Canvas Illustration model in Nimi Center.`,
        ),
      };
    }
  }

  return {
    ok: true,
    spec: {
      type: "image-generate",
      prompt: `${trimmedPrompt}, ${preset.promptSuffix}`,
      negativePrompt: imageCaps?.supportsNegativePrompt
        ? DEFAULT_NEGATIVE_PROMPT
        : "",
      n: 1,
      size,
      aspectRatio,
      quality: "",
      style: "",
    },
  };
}

export function buildIllustrationSpec(input: {
  readonly prompt: string;
  readonly styleId: IllustrationStyleId;
  readonly aspectRatio: IllustrationAspectRatio;
  readonly configSnapshot?: NimiAIConfigSnapshot | null;
}): NimiLocalAppImageGenerateSpec {
  const resolved = resolveIllustrationSpec(input);
  if (!resolved.ok) {
    throw resolved.error;
  }
  return resolved.spec;
}

export function bytesToDataURL(bytes: Uint8Array, mimeType: string): DataURL {
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
    const slice = bytes.subarray(
      offset,
      Math.min(offset + chunkSize, bytes.byteLength),
    );
    binary += String.fromCharCode(...slice);
  }
  const base64 = btoa(binary);
  return `data:${mimeType};base64,${base64}` as DataURL;
}

function pickPrimaryImageArtifact(
  artifacts: readonly NimiLocalAppScenarioArtifact[],
): NimiLocalAppScenarioArtifact | null {
  if (artifacts.length === 0) {
    return null;
  }
  return (
    artifacts.find((item) => item.artifactRole === "primary") ??
    artifacts.find((item) => item.mimeType.startsWith("image/")) ??
    artifacts[0]
  );
}

function createClientSubmissionId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return `excalidraw-img-${crypto.randomUUID()}`;
  }
  return `excalidraw-img-${Date.now()}-${Math.random()
    .toString(36)
    .slice(2, 10)}`;
}

/**
 * Generates an illustration using the optional `illustration` (`image.generate`)
 * Nimi AI slot via `scope.client.ai.scenarioJobs`.
 */
export async function runNimiCanvasIllustration(options: {
  readonly prompt: string;
  readonly styleId: IllustrationStyleId;
  readonly aspectRatio: IllustrationAspectRatio;
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: IllustrationProgress) => void;
}): Promise<CanvasIllustrationResult> {
  if (!options.prompt.trim()) {
    return {
      ok: false,
      error: new Error(
        "Enter a short description of the illustration to generate.",
      ),
    };
  }

  const guard = await guardNimiRuntime({
    feature: "Generate Canvas Illustration",
    action: "ai",
    slotId: NIMI_SLOT_ILLUSTRATION,
  });

  if (!guard.ok) {
    if (isNimiConnectionRequiredResult(guard)) {
      return { ok: false, blocked: guard };
    }
    return {
      ok: false,
      error: new Error("Nimi Runtime unavailable."),
    };
  }

  const scope = guard.scope;
  if (options.signal?.aborted || scope.signal.aborted) {
    return { ok: false, cancelled: true };
  }

  let configSnapshot: NimiAIConfigSnapshot | null = null;
  if (typeof scope.client?.aiConfig?.get === "function") {
    try {
      configSnapshot = await scope.client.aiConfig.get({
        slotId: NIMI_SLOT_ILLUSTRATION,
      });
    } catch {
      configSnapshot = null;
    }
  }

  if (options.signal?.aborted || scope.signal.aborted) {
    return { ok: false, cancelled: true };
  }

  const resolvedSpec = resolveIllustrationSpec({
    prompt: options.prompt,
    styleId: options.styleId,
    aspectRatio: options.aspectRatio,
    configSnapshot,
  });
  if (!resolvedSpec.ok) {
    return {
      ok: false,
      error: resolvedSpec.error,
    };
  }
  const spec = resolvedSpec.spec;
  const fallbackDims =
    ASPECT_RATIO_DIMENSIONS[options.aspectRatio] ??
    ASPECT_RATIO_DIMENSIONS["1:1"];

  let cancelled = false;
  let activeJobId: string | null = null;
  let cancelSubscription: (() => Promise<void>) | null = null;

  const triggerCancel = () => {
    cancelled = true;
    void cancelSubscription?.().catch(() => undefined);
    if (activeJobId) {
      const jobToCancel = activeJobId;
      activeJobId = null;
      void scope.client.ai.scenarioJobs
        .cancel(jobToCancel, "cancelled_by_user")
        .catch(() => undefined);
    }
  };

  const unregisterTask = nimiActiveTasks.register(triggerCancel);
  options.signal?.addEventListener("abort", triggerCancel, { once: true });
  scope.signal.addEventListener("abort", triggerCancel, { once: true });

  try {
    const submitted = await scope.client.ai.scenarioJobs.submit(spec, {
      clientSubmissionId: createClientSubmissionId(),
      selection: { slotId: NIMI_SLOT_ILLUSTRATION },
    });

    let job = submitted.job;
    activeJobId = job.jobId;
    options.onProgress?.({
      status: job.status,
      progressPercent: job.progressPercent,
    });

    if (cancelled || options.signal?.aborted || scope.signal.aborted) {
      triggerCancel();
      return { ok: false, cancelled: true };
    }

    if (
      job.status !== "completed" &&
      job.status !== "failed" &&
      job.status !== "canceled" &&
      job.status !== "timeout"
    ) {
      const subscription = await scope.client.ai.scenarioJobs.subscribe(
        job.jobId,
      );
      cancelSubscription = () => subscription.cancel();

      for await (const event of subscription) {
        if (cancelled || options.signal?.aborted || scope.signal.aborted) {
          triggerCancel();
          return { ok: false, cancelled: true };
        }
        job = event.job;
        options.onProgress?.({
          status: job.status,
          progressPercent: job.progressPercent,
        });
        if (
          event.eventType === "completed" ||
          event.eventType === "failed" ||
          event.eventType === "canceled" ||
          event.eventType === "timeout"
        ) {
          break;
        }
      }
    }

    activeJobId = null;

    if (cancelled || job.status === "canceled") {
      return { ok: false, cancelled: true };
    }

    if (job.status !== "completed") {
      const detail =
        job.reasonDetail || job.reasonCode || `status=${job.status}`;
      return {
        ok: false,
        error: new Error(`Image generation failed (${detail}).`),
      };
    }

    let primaryArtifact = pickPrimaryImageArtifact(job.artifacts);
    if (!primaryArtifact) {
      const refreshed = await scope.client.ai.scenarioJobs.get(job.jobId);
      if (cancelled || options.signal?.aborted || scope.signal.aborted) {
        return { ok: false, cancelled: true };
      }
      primaryArtifact = pickPrimaryImageArtifact(refreshed.job.artifacts);
    }

    if (!primaryArtifact) {
      return {
        ok: false,
        error: new Error(
          "Image generation completed without an image artifact.",
        ),
      };
    }

    let bytes = primaryArtifact.bytes;
    let mimeType = primaryArtifact.mimeType || "image/png";
    if (!bytes || bytes.byteLength === 0) {
      const fetched = await scope.client.ai.artifacts.read(
        primaryArtifact.artifactId,
      );
      if (cancelled || options.signal?.aborted || scope.signal.aborted) {
        return { ok: false, cancelled: true };
      }
      bytes = fetched.bytes;
      mimeType = fetched.mimeType || mimeType;
    }

    if (!bytes || bytes.byteLength === 0) {
      return {
        ok: false,
        error: new Error("Generated image artifact was empty."),
      };
    }

    const dataUrl = bytesToDataURL(bytes, mimeType);
    const width =
      primaryArtifact.width > 0 ? primaryArtifact.width : fallbackDims.width;
    const height =
      primaryArtifact.height > 0 ? primaryArtifact.height : fallbackDims.height;

    return {
      ok: true,
      image: {
        bytes,
        mimeType,
        dataUrl,
        width,
        height,
        artifactId: primaryArtifact.artifactId,
      },
    };
  } catch (error) {
    if (cancelled || options.signal?.aborted || scope.signal.aborted) {
      return { ok: false, cancelled: true };
    }
    return {
      ok: false,
      error: error instanceof Error ? error : new Error(String(error)),
    };
  } finally {
    unregisterTask();
    options.signal?.removeEventListener("abort", triggerCancel);
    scope.signal.removeEventListener("abort", triggerCancel);
  }
}

/**
 * Inserts a generated illustration onto the Excalidraw canvas centered in the
 * current viewport, with full Undo/Redo support.
 */
export function insertIllustrationOnCanvas(
  excalidrawAPI: ExcalidrawImperativeAPI,
  image: GeneratedCanvasIllustration,
): string {
  const fileId = `nimi-img-${Date.now()}-${Math.random()
    .toString(36)
    .slice(2, 8)}` as FileId;

  const allowedMime: BinaryFileData["mimeType"] =
    image.mimeType === "image/jpeg" ||
    image.mimeType === "image/webp" ||
    image.mimeType === "image/gif" ||
    image.mimeType === "image/svg+xml"
      ? image.mimeType
      : "image/png";

  const now = Date.now();
  excalidrawAPI.addFiles([
    {
      id: fileId,
      dataURL: image.dataUrl,
      mimeType: allowedMime,
      created: now,
      lastRetrieved: now,
    },
  ]);

  const appState = excalidrawAPI.getAppState();
  const maxCanvasDim = 420;
  const aspect = image.width / Math.max(1, image.height);
  const displayWidth =
    aspect >= 1 ? maxCanvasDim : Math.round(maxCanvasDim * aspect);
  const displayHeight =
    aspect >= 1 ? Math.round(maxCanvasDim / aspect) : maxCanvasDim;

  const zoom = appState.zoom?.value || 1;
  const centerX = -appState.scrollX + appState.width / (2 * zoom);
  const centerY = -appState.scrollY + appState.height / (2 * zoom);

  const imageElement = newImageElement({
    type: "image",
    fileId,
    status: "saved",
    x: Math.round(centerX - displayWidth / 2),
    y: Math.round(centerY - displayHeight / 2),
    width: displayWidth,
    height: displayHeight,
  });

  const existingElements = excalidrawAPI.getSceneElementsIncludingDeleted();
  excalidrawAPI.updateScene({
    elements: [...existingElements, imageElement],
    appState: {
      selectedElementIds: { [imageElement.id]: true },
    },
    captureUpdate: CaptureUpdateAction.IMMEDIATELY,
  });

  return imageElement.id;
}
