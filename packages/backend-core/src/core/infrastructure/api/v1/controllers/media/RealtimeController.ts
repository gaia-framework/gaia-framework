import { inject } from "inversify";
import CoreTypes from "../../../../di/types.js";
import { OpenAIRealtimeProvider } from "../../../../ai/llm/providers/openai/realtime/OpenAIRealtimeProvider.js";
import { Request, Response } from "express";
import { SpeechProviderFactory } from "../../../../../domain/factories/speech/SpeechProviderFactory.js";
import { RealtimeSessionConfig } from "../../../../../domain/models/speech/RealtimeSessionConfig.js";
import { ToolReference } from "../../../../../domain/models/tools/ToolReference.js";
import { AppError } from "../../../../../../shared/types/errorTypes.js";

export class RealtimeController {
  constructor(
    @inject(CoreTypes.SpeechProviderFactory) private readonly speechProviderFactory: SpeechProviderFactory
  ) {}

  async getProviders(_req: Request, res: Response) {
    try {
      res.status(200).json({
        providers: this.speechProviderFactory.listRealtimeProviders(),
      });
    } catch (error) {
      this.sendErrorResponse(res, error);
    }
  }

  async createSession(req: Request, res: Response) {
    try {
      const config = this.toRealtimeSessionConfig(req.body);
      const realtimeService = this.speechProviderFactory.getRealtimeSpeechProvider('openai') as OpenAIRealtimeProvider;
      const response = await realtimeService.createRealtimeSession(config);
      res.status(200).json(response);
    } catch (error) {
      this.sendErrorResponse(res, error);
    }
  }

  async handleWebRtcOffer(req: Request, res: Response) {
    try {
      const offer = typeof req.body === 'string' ? req.body : req.body.offer;
      if (typeof offer !== 'string' || offer.trim().length === 0) {
        return res.status(400).json({ error: 'WebRTC offer must be a non-empty SDP string.' });
      }

      const config = this.toRealtimeSessionConfig(req.body);

      const realtimeService = await this.speechProviderFactory.getRealtimeSpeechProvider('openai') as OpenAIRealtimeProvider;

      const response = await realtimeService.handleWebRtcOffer(offer, config);
      res.status(200).send(response);
    } catch (error) {
      this.sendErrorResponse(res, error);
    }
  }

  private sendErrorResponse(res: Response, error: unknown): Response {
    if (error instanceof AppError) {
      if (error.statusCode === 500) {
        return res.status(500).json({ error: 'Internal Server Error' });
      }

      return res.status(error.statusCode).json(error.toJSON());
    }

    return res.status(500).json({ error: 'Internal Server Error' });
  }

  private toRealtimeSessionConfig(body: unknown): RealtimeSessionConfig | undefined {
    if (!body || typeof body !== 'object') {
      return undefined;
    }

    const maybeBody = body as RealtimeSessionConfig;
    return {
      instructions: typeof maybeBody.instructions === 'string' ? maybeBody.instructions : undefined,
      useUserInstructions: typeof maybeBody.useUserInstructions === 'boolean'
        ? maybeBody.useUserInstructions
        : undefined,
      tools: this.normalizeToolReferences(maybeBody.tools),
      model: typeof maybeBody.model === 'string' ? maybeBody.model : undefined,
      voice: typeof maybeBody.voice === 'string' ? maybeBody.voice : undefined,
      useAudio: typeof maybeBody.useAudio === 'boolean' ? maybeBody.useAudio : undefined,
    };
  }

  private normalizeToolReferences(tools: unknown): ToolReference[] | undefined {
    if (!Array.isArray(tools)) {
      return undefined;
    }

    return tools.flatMap((tool): ToolReference[] => {
      if (!tool || typeof tool !== 'object' || !('name' in tool) || typeof tool.name !== 'string') {
        return [];
      }

      const name = tool.name.trim();
      return name.length > 0 ? [{ name }] : [];
    });
  }
}
