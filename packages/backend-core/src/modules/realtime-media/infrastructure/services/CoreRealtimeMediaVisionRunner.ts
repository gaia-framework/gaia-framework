import type { ConversationAppService } from "../../../../core/application/services/conversations/ConversationAppService.js";
import type { RunAppService } from "../../../../core/application/services/runs/RunAppService.js";
import type { ModelService } from "../../../../core/domain/services/models/ModelService.js";
import type { ConfigService } from "@gaia-framework/config";
import {
  RealtimeMediaVisionRunnerError,
  type RealtimeMediaVisionRunner,
} from "../../application/ports/RealtimeMediaVisionRunner.js";

export class CoreRealtimeMediaVisionRunner implements RealtimeMediaVisionRunner {
  constructor(
    private readonly getConversations: () => ConversationAppService,
    private readonly getRuns: () => RunAppService,
    private readonly getModels: () => ModelService,
    private readonly config: ConfigService,
  ) {}

  async prepare(input: { userId: string; sessionId: string; analysisId: string }): Promise<{ conversationId: string }> {
    const model = this.config.getOptionalString("realtimeMedia.visionModel")?.trim() || this.getModels().getDefaultModel();
    const modelInfo = (await this.getModels().getModels()).find(candidate => candidate.id === model);
    if (!modelInfo || modelInfo.disabled === true) {
      throw new RealtimeMediaVisionRunnerError("vision_model_unavailable");
    }
    if (!modelInfo.inputModalities?.includes("image")) {
      throw new RealtimeMediaVisionRunnerError("vision_model_not_image_capable");
    }
    const conversations = this.getConversations();
    const existing = await conversations.getConversation({
      userId: input.userId,
      source: "realtime_media_analysis",
      sourceConversationId: input.analysisId,
    });
    if (existing?.id) return { conversationId: existing.id };
    const conversation = await conversations.createConversation({
      userId: input.userId,
      model,
      title: "Realtime camera analysis",
      source: "realtime_media_analysis",
      sourceConversationId: input.analysisId,
    }, `realtime-media-analysis:${input.analysisId}`);
    return { conversationId: conversation.id };
  }

  async start(input: { userId: string; sessionId: string; conversationId: string; prompt: string; mediaIds: string[] }): Promise<{ runId: string }> {
    const result = await this.getRuns().createRun({
      userId: input.userId,
      conversationId: input.conversationId,
      content: [
        { type: "text", text: input.prompt },
        ...input.mediaIds.map(mediaId => ({ type: "image" as const, mediaId })),
      ],
      tools: [],
      origin: "interactive",
    });
    return { runId: result.runId };
  }

  async status(userId: string, runId: string): Promise<"queued" | "running" | "completed" | "failed" | "canceled" | "missing"> {
    const run = await this.getRuns().getRun(runId, userId);
    if (!run) return "missing";
    return run.status === "cancelled" ? "canceled" : run.status;
  }

  async cancel(userId: string, runId: string): Promise<void> {
    await this.getRuns().cancelRun(runId, userId);
  }

  async releaseInputMedia(userId: string, runId: string, mediaIds: string[]): Promise<void> {
    await this.getRuns().releaseTransientInputMedia(runId, userId, mediaIds);
  }
}
