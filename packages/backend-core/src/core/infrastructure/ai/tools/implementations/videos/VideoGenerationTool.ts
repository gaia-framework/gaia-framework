import { inject, injectable } from "inversify";
import { BaseTool } from "../../base/BaseTool.js";
import { ToolFunctionSpec } from "../../base/ToolSpec.js";
import { videoGenerationToolSchemas } from "./schemas.js";
import CoreTypes from "../../../../di/types.js";
import { VideoGenerationToolService } from "./VideoGenerationToolService.js";

@injectable()
export class VideoGenerationTool extends BaseTool {
  id: string = "videoGeneration";
  description: string = "Video Generation tool";

  constructor(
    @inject(CoreTypes.VideoGenerationToolService) private readonly videoGenerationToolService: VideoGenerationToolService,
  ) { 
    super();
  }

  getFunctions(): ToolFunctionSpec[] {
    return [
      {
        schema: videoGenerationToolSchemas.generate_video,
        handler: (args: any, userId: string, _conversationId, context) =>
          this.videoGenerationToolService.generateVideo(args, userId, context),
      },
      {
        schema: videoGenerationToolSchemas.get_video_models,
        handler: () => this.videoGenerationToolService.getModels(),
      },
    ];
  }
}
