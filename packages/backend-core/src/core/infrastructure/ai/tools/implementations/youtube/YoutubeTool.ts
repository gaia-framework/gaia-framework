import { inject, injectable } from "inversify";
import { BaseTool } from "../../base/BaseTool.js";
import { ToolFunctionSpec } from "../../base/ToolSpec.js";
import { youtubeToolSchemas } from "./schemas.js";
import CoreTypes from "../../../../di/types.js";
import { LoggerService } from "../../../../../domain/ports/services/LoggerService.js";
import { YoutubeVideoTranscriptionService } from "../../../../services/youtube/YoutubeVideoTranscriptionService.js";

@injectable()
export class YoutubeTool extends BaseTool {
  id: string = "youtube";
  description: string = "Youtube tool";

  constructor(
    @inject(CoreTypes.YoutubeVideoTranscriptionService)
    private readonly youtubeVideoTranscriptionService: YoutubeVideoTranscriptionService,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
  ) {
    super();
  }

  getFunctions(): ToolFunctionSpec[] {
    return [
      {
        schema: youtubeToolSchemas.transcribe_youtube_video,
        handler: (args: any) => this.handleTranscribeYoutubeVideo(args),
      },
      {
        schema: youtubeToolSchemas.summarize_youtube_video,
        handler: (args: any) => this.handleTranscribeYoutubeVideo(args),
      },
    ];
  }

  private async handleTranscribeYoutubeVideo(args: any): Promise<string> {
    try {
      return await this.youtubeVideoTranscriptionService.transcribeYoutubeVideo({
        url: args.url,
        preferExistingCaptions: args.preferExistingCaptions ?? true,
        segmentDurationSeconds: args.segmentDurationSeconds,
      });
    } catch (error: any) {
      this.loggerService.error("Failed to transcribe YouTube video:", error);
      return `Failed to transcribe YouTube video: ${error?.message ?? error}`;
    }
  }
}
