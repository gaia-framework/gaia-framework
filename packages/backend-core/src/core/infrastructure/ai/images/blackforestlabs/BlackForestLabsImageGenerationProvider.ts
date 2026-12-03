import { inject, injectable } from "inversify";
import { ImageGenerationModelInfo } from "../../../../domain/models/images/ImageGenerationModelInfo.js";
import { GenerateImageParams, ImageGenerationProvider } from "../../../../domain/ports/ai/images/ImageGenerationProvider.js";
import { ConfigService } from "@gaia-framework/config";
import CoreTypes from "../../../di/types.js";

interface AsyncResponse {
  id: string;
}

interface ResultResponse {
  id: string;
  status: "Task not found" | "Pending" | "Request Moderated" | "Content Moderated" | "Ready" | "Error";
  result: any | null;
}

@injectable()
export class BlackForestLabsImageGenerationProvider implements ImageGenerationProvider {
  readonly id: string = "bfl";
  
  private readonly baseUrl: string;
  private readonly apiKey: string;

  constructor(
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService
  ) {
    this.baseUrl = "https://api.bfl.ml";
    this.apiKey = this.configService.getString('ai.images.providers.blackforestlabs.apiKey');
  }

  /**
   * Generates images given a prompt and a model.
   * - This method:
   *   1. Submits a generation task to the chosen endpoint.
   *   2. Polls until the result is ready.
   *   3. Returns the resulting images.
   * 
   * @param prompt The prompt to use for image generation.
   * @param model The model name
   * @returns A promise that resolves to an array of image strings (e.g. base64).
   */
  async generateImages(params: GenerateImageParams): Promise<string[]> {
    const { prompt, model = "bfl/flux-2-pro" } = params;
    if (!model.startsWith("bfl/")) {
      throw new Error(`Unsupported model provider: ${model}`);
    }

    const modelToUse = model.replace("bfl/", "");

    const endpoint = this.getEndpointForModel(modelToUse);
    if (!endpoint) {
      throw new Error(`Unsupported model: ${modelToUse}`);
    }

    const body = this.getRequestBodyForModel(modelToUse, prompt);
    const taskId = await this.submitTask(endpoint, body);
    const result = await this.pollForResult(taskId);

    if (result.result && result.result.sample) {
      return [result.result.sample];
    }

    return [];
  }

  /**
   * Determine the endpoint URL fragment based on the model.
   */
  private getEndpointForModel(model: string): string | null {
    switch (model) {
      case "flux-pro":
        return "/v1/flux-pro";
      case "flux-pro-1.1":
        return "/v1/flux-pro-1.1";
      case "flux-dev":
        return "/v1/flux-dev";
      case "flux-pro-1.1-ultra":
        return "/v1/flux-pro-1.1-ultra";
      case "flux-pro-1.0-fill":
        return "/v1/flux-pro-1.0-fill";
      case "flux-pro-1.0-canny":
        return "/v1/flux-pro-1.0-canny";
      case "flux-pro-1.0-depth":
        return "/v1/flux-pro-1.0-depth";
      case "flux-2-pro":
        return "/v1/flux-2-pro";
      case "flux-2-flex":
        return "/v1/flux-2-flex";
      default:
        return null;
    }
  }

  /**
   * Create a basic request body for each model type. 
   * You can enhance or customize these parameters as needed.
   */
  private getRequestBodyForModel(model: string, prompt: string): any {
    switch (model) {
      case "flux-pro":
        // No explicitly required fields. At minimum, provide prompt.
        return {
          prompt: prompt || "default prompt",
          width: 512,
          height: 512,
          steps: 40,
          guidance: 2.5,
          prompt_upsampling: false
        };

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

      case "flux-pro-1.0-canny":
        // "prompt" and "control_image" are required.
        return {
          prompt: prompt || "default prompt",    // REQUIRED
          control_image: "BASE64_ENCODED_IMAGE", // REQUIRED
          steps: 50,
          guidance: 30,
          safety_tolerance: 2,
          prompt_upsampling: false
        };

      case "flux-pro-1.0-depth":
        // "prompt" and "control_image" are required.
        return {
          prompt: prompt || "default prompt",    // REQUIRED
          control_image: "BASE64_ENCODED_IMAGE", // REQUIRED
          steps: 50,
          guidance: 15,
          safety_tolerance: 2,
          prompt_upsampling: false
        };
      case "flux-2-pro":
        return {
          prompt: prompt,
          width: 1920,
          height: 1080,
          safety_tolerance: 2,
        };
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

  /**
   * Submit a generation task and return the task ID.
   */
  private async submitTask(endpoint: string, body: any): Promise<string> {
    const url = `${this.baseUrl}${endpoint}`;
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "x-key": this.apiKey,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(body)
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Error submitting task: ${errorText}`);
    }

    const data = await response.json();
    const dataResponse = data as AsyncResponse;
    return dataResponse.id;
  }

  /**
   * Poll the get_result endpoint until we have a final status.
   * Returns the final ResultResponse.
   */
  private async pollForResult(taskId: string): Promise<ResultResponse> {
    const pollInterval = 2000; // 2 seconds
    const timeout = 5 * 60 * 1000; // 5 minutes
    const startTime = Date.now();

    while (true) {
      const result = await this.getResult(taskId);

      if (result.status === "Ready") {
        return result;
      } else if (result.status === "Error" || result.status === "Task not found") {
        throw new Error(`Task ${taskId} failed or not found. Status: ${result.status}`);
      } else if (result.status === "Request Moderated" || result.status === "Content Moderated") {
        throw new Error(`Task ${taskId} was moderated and cannot be completed.`);
      }

      // Check timeout
      if (Date.now() - startTime > timeout) {
        throw new Error(`Timed out waiting for task ${taskId} to complete.`);
      }

      await this.delay(pollInterval);
    }
  }

  /**
   * Get the result of a task by ID.
   */
  private async getResult(id: string): Promise<ResultResponse> {
    const url = new URL(`${this.baseUrl}/v1/get_result`);
    url.searchParams.set("id", id);

    const response = await fetch(url.toString(), {
      method: "GET",
      headers: {
        "x-key": this.apiKey
      }
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Error getting result: ${errorText}`);
    }

    const data = await response.json();
    return data as ResultResponse;
  }

  private delay(ms: number) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  getModels(): ImageGenerationModelInfo[] {
    return [
      {
        id: `bfl/flux-pro`,
        providerModel: `flux-pro`,
        displayName: `Flux Pro`,
        provider: "Black Forest Labs",
        type: 'image'
      },
      {
        id: `bfl/flux-pro-1.1`,
        providerModel: `flux-pro-1.1`,
        displayName: `Flux Pro 1.1`,
        provider: "Black Forest Labs",
        type: 'image'
      },
      {
        id: `bfl/flux-dev`,
        providerModel: `flux-dev`,
        displayName: `Flux Dev`,
        provider: "Black Forest Labs",
        type: 'image'
      },
      {
        id: `bfl/flux-pro-1.1-ultra`,
        providerModel: `flux-pro-1.1-ultra`,
        displayName: `Flux Pro 1.1 Ultra`,
        provider: "Black Forest Labs",
        type: 'image'
      },
      {
        id: 'bfl/flux-2-pro',
        providerModel: 'flux-pro-2-pro',
        displayName: 'Flux Pro 2.0 Pro',
        provider: 'Black Forest Labs',
        type: 'image'
      },
      {
        id: 'bfl/flux-2-flex',
        providerModel: 'flux-2-flex',
        displayName: 'Flux Pro 2.0 Flex',
        provider: 'Black Forest Labs',
        type: 'image'
      }
    ]
  }
}