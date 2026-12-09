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
        // Chat displays must use the original Library IDs. The model may receive the same images as inline bytes.
        resultDisplay: result => {
          if (!result || typeof result !== 'object' || !('images' in result) || !Array.isArray(result.images)) return JSON.parse(JSON.stringify(result ?? null));
          return { images: result.images.map((image: unknown) => {
            if (image && typeof image === 'object' && 'type' in image && image.type === 'image' &&
                'mediaId' in image && typeof image.mediaId === 'string') return { type: 'image', mediaId: image.mediaId };
            return JSON.parse(JSON.stringify(image ?? null));
          }) };
        },
        approval: { mode: 'allow', approvalCategory: 'external_action', summary: 'Send the selected image to the image provider',
          mandatoryWhen: args => typeof args === 'object' && args !== null && 'sourceMediaId' in args },
        handler: (args, userId, conversationId, context) => {
          const conversation = context?.conversation;
          const scope = context?.runId && context.userId === userId && conversation?.id === conversationId && conversation?.workingContext
            ? { runId: context.runId, conversationId: conversation.id, messageIds: conversation.workingContext.messageIds }
            : undefined;
          return this.imageGenerationToolService.generateImage({ ...args, abortSignal: context?.abortSignal }, userId, scope);
        },
      },
    ];
  }
}
