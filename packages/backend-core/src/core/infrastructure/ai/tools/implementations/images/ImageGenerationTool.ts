import { inject, injectable } from "inversify";
import { BaseTool } from "../../base/BaseTool.js";
import { ToolFunctionSpec } from "../../base/ToolSpec.js";
import { ImageGenerationToolService } from "./ImageGenerationToolService.js";
import { imageGenerationToolSchemas } from "./schemas.js";
import CoreTypes from "../../../../di/types.js";

@injectable()
export class ImageGenerationTool extends BaseTool {
  id: string = "imageGeneration";
  description: string = "Image Generation tool";

  constructor(
    @inject(CoreTypes.ImageGenerationToolService) private readonly imageGenerationToolService: ImageGenerationToolService,
  ) {
    super();
  }

  getFunctions(): ToolFunctionSpec[] {
    return [
      {
        schema: imageGenerationToolSchemas.generate_image,
        handler: (args, userId, _conversationId, context) => this.imageGenerationToolService.generateImage({ ...args, abortSignal: context?.abortSignal }, userId),
      },
    ];
  }
}
