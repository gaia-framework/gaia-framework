import type { ImageOutputOptions } from "../../models/images/ImageOutputOptions.js";
import { ImageGenerationModelInfo } from "../../models/images/ImageGenerationModelInfo.js";

export interface ImageService {
  generateImages(
    prompt: string,
    model?: string,
    numberOfImages?: number,
    options?: ImageOutputOptions & { size?: string; abortSignal?: AbortSignal },
  ): Promise<string[]>;
  getModels(): ImageGenerationModelInfo[];
  getDefaultModel(): string;
}
