import { setTimeout as delay } from "node:timers/promises";
import { AIExecutionFailure } from "../../../../domain/errors/AIExecutionFailure.js";
import { ImageOutputValidationError, validateImageSize } from "../../../../domain/models/images/ImageOutputOptions.js";
import { validateGenerationOutputOptions } from "../../../../domain/services/media/ImageGenerationOptionsPolicy.js";
import { inject, injectable } from "inversify";
import { ImageGenerationModelInfo } from "../../../../domain/models/images/ImageGenerationModelInfo.js";
import { GenerateImageParams, ImageGenerationProvider } from "../../../../domain/ports/ai/images/ImageGenerationProvider.js";
import { ConfigService } from "@gaia-framework/config";
import CoreTypes from "../../../di/types.js";

const flux31 = "flux-3.1-image";
const flux31Capabilities = {
  outputFormats: ["jpeg", "png"] as const,
  sizes: ["auto", "1024x1024", "1536x1024", "1024x1536"],
  customSize: { multiple: 1, maxEdge: 11600, minPixels: 250000, maxPixels: 16822272, maxAspectRatio: 8 },
  maxOutputImages: 1,
};

const models = new Map([
  [flux31, "FLUX 3.1 Image"],
  ["flux-pro-1.1", "Flux Pro 1.1"],
  ["flux-dev", "Flux Dev"],
  ["flux-pro-1.1-ultra", "Flux Pro 1.1 Ultra"],
  ["flux-2-pro", "Flux Pro 2.0 Pro"],
  ["flux-2-flex", "Flux Pro 2.0 Flex"],
]);

@injectable()
export class BlackForestLabsImageGenerationProvider implements ImageGenerationProvider {
  readonly id = "bfl";
  private readonly apiKey: string;

  constructor(@inject(CoreTypes.ConfigService) config: ConfigService) {
    this.apiKey = config.getString("ai.images.providers.blackforestlabs.apiKey");
  }

  async generateImages(params: GenerateImageParams): Promise<string[]> {
    const model = (params.model ?? "bfl/flux-2-pro").slice(4);
    if ((params.model && !params.model.startsWith("bfl/")) || (!models.has(model) && model !== "flux-pro-1.0-fill")) {
      throw new Error(`Unsupported Black Forest Labs model: ${params.model}`);
    }

    const body = model === flux31 ? this.flux31Body(params) : this.getRequestBodyForModel(model, params.prompt);
    const timeout = AbortSignal.timeout(5 * 60 * 1000);
    const signal = params.abortSignal ? AbortSignal.any([params.abortSignal, timeout]) : timeout;
    try {
      signal.throwIfAborted();
      const response = await fetch(`https://api.bfl.ai/v1/${model}`, {
        method: "POST", redirect: "error", signal,
        headers: { "x-key": this.apiKey, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error(`Black Forest Labs rejected the image request (HTTP ${response.status}).`);
      const task = await response.json() as { polling_url?: string };
      if (!task.polling_url) throw new Error("Black Forest Labs did not return a polling URL.");
      const pollingUrl = new URL(task.polling_url);
      if (pollingUrl.protocol !== "https:" || pollingUrl.port || pollingUrl.username || pollingUrl.password ||
          !/^api(?:\.[a-z0-9-]+)*\.bfl\.ai$/.test(pollingUrl.hostname)) {
        throw new Error("Black Forest Labs returned an invalid polling URL.");
      }
      return [await this.pollResult(pollingUrl, signal)];
    } catch (error) {
      if (params.abortSignal?.aborted) throw new AIExecutionFailure({ code: "operation_cancelled", category: "cancelled",
        statusCode: 499, retryable: false, message: "Image generation was cancelled." });
      if (timeout.aborted) throw new AIExecutionFailure({ code: "provider_timeout", category: "timeout",
        statusCode: 504, retryable: false, message: "Black Forest Labs image generation timed out." });
      throw error;
    }
  }

  private flux31Body(params: GenerateImageParams) {
    validateGenerationOutputOptions(params, flux31Capabilities);
    if (params.numberOfImages !== undefined && params.numberOfImages !== 1) {
      throw new AIExecutionFailure({ code: "provider_request_rejected", category: "invalid_input",
        statusCode: 422, retryable: false, message: "FLUX 3.1 generates one image per request." });
    }
    const size = params.size ?? "auto";
    try {
      validateImageSize(size, flux31Capabilities.sizes, flux31Capabilities.customSize);
    } catch (error) {
      if (!(error instanceof ImageOutputValidationError)) throw error;
      throw new AIExecutionFailure({ code: "provider_request_rejected", category: "invalid_input",
        statusCode: 422, retryable: false, message: error.message });
    }
    const [width, height] = size.split("x").map(Number);
    return { prompt: params.prompt, ...(size === "auto" ? {} : { width, height }),
      ...(params.outputFormat ? { output_format: params.outputFormat } : {}) };
  }

  private async pollResult(url: URL, signal: AbortSignal): Promise<string> {
    for (;;) {
      const response = await fetch(url, { headers: { "x-key": this.apiKey }, redirect: "error", signal });
      if (!response.ok) throw new Error(`Black Forest Labs polling failed (HTTP ${response.status}).`);
      const { status, result } = await response.json() as { status: string; result?: { sample?: string } | null };
      if (status === "Ready" && typeof result?.sample === "string" && result.sample) return result.sample;
      if (!["Pending", "Reasoning", "Generating"].includes(status)) {
        throw new Error(`Black Forest Labs did not return an image (status: ${status}).`);
      }
      await delay(2000, undefined, { signal });
    }
  }

  private getRequestBodyForModel(model: string, prompt: string) {
    switch (model) {
      case "flux-pro-1.1":
        // No explicitly required fields. Providing prompt is sensible.
        return {
          prompt: prompt || "default prompt",
          width: 512,
          height: 512,
          prompt_upsampling: false
        };

      case "flux-dev":
        // No explicitly required fields. Provide prompt.
        return {
          prompt: prompt || "default prompt",
          width: 512,
          height: 512,
          steps: 28,
          guidance: 3.0,
          prompt_upsampling: false
        };

      case "flux-pro-1.1-ultra":
        // No explicitly required fields. Provide prompt.
        return {
          prompt: prompt || "default prompt",
          aspect_ratio: "16:9",
          raw: false
        };

      case "flux-pro-1.0-fill":
        // "image" is required. Provide a base64 image string.
        // Prompt is optional, but let's provide it.
        return {
          image: "BASE64_ENCODED_IMAGE_HERE", // REQUIRED
          prompt: prompt || "default prompt",
          steps: 50,
          guidance: 60,
          output_format: "jpeg",
          safety_tolerance: 2,
          prompt_upsampling: false
        };

      case "flux-2-pro":
      case "flux-2-flex":
        return {
          prompt: prompt,
          width: 1920,
          height: 1080,
          safety_tolerance: 2,
        };
      default:
        return {};
    }
  }

  getModels(): ImageGenerationModelInfo[] {
    return Array.from(models, ([model, displayName]) => ({
      id: `bfl/${model}`, providerModel: model, displayName, provider: "Black Forest Labs", type: "image",
      ...(model === flux31 ? { capabilities: flux31Capabilities } : {}),
    }));
  }
}
