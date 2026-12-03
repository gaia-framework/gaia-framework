import { inject, injectable } from "inversify";
import type { Response } from "express";
import { z } from "zod";
import type { AuthenticatedRequest } from "../../../../shared/types/authTypes.js";
import { AppError } from "../../../../shared/types/errorTypes.js";
import type { RealtimeMediaAppService } from "../../application/services/RealtimeMediaAppService.js";
import type { RealtimeMediaAnalysis, RealtimeMediaRecording, RealtimeMediaSession } from "../../domain/entities/RealtimeMedia.js";
import { RealtimeMediaTypes } from "../di/types.js";
import { AnalysisSchema, CreateSessionSchema, LimitSchema, RecordingSchema } from './RealtimeMediaRequestSchemas.js';

@injectable()
export class RealtimeMediaController {
  constructor(@inject(RealtimeMediaTypes.AppService) private readonly service: RealtimeMediaAppService) {}

  capabilities = async (req: AuthenticatedRequest, res: Response) => this.respond(res, async () => {
    this.requireUser(req);
    return await this.service.capabilities();
  });

  createSession = async (req: AuthenticatedRequest, res: Response) => this.respond(res, async () => {
    const result = CreateSessionSchema.parse(req.body);
    return sessionResponse(await this.service.createSession(this.requireUser(req), result));
  }, 201);

  listSessions = async (req: AuthenticatedRequest, res: Response) => this.respond(res, async () => ({
    sessions: (await this.service.listSessions(this.requireUser(req), this.limit(req.query.limit))).map(sessionResponse),
  }));

  getSession = async (req: AuthenticatedRequest, res: Response) => this.respond(res, async () => sessionResponse(await this.service.getSession(this.requireUser(req), String(req.params.id))));
  stopSession = async (req: AuthenticatedRequest, res: Response) => this.respond(res, async () => sessionResponse(await this.service.stopSession(this.requireUser(req), String(req.params.id))));
  viewerGrant = async (req: AuthenticatedRequest, res: Response) => this.respond(res, async () => await this.service.createViewerGrant(this.requireUser(req), String(req.params.id)), 201);
  startRecording = async (req: AuthenticatedRequest, res: Response) => this.respond(res, async () => recordingResponse(await this.service.startRecording(
    this.requireUser(req),
    String(req.params.id),
    RecordingSchema.parse(req.body ?? {}),
  )), 201);
  listRecordings = async (req: AuthenticatedRequest, res: Response) => this.respond(res, async () => ({ recordings: (await this.service.listRecordings(this.requireUser(req), String(req.params.id), this.limit(req.query.limit))).map(recordingResponse) }));
  getRecording = async (req: AuthenticatedRequest, res: Response) => this.respond(res, async () => recordingResponse(await this.service.getRecording(this.requireUser(req), String(req.params.id))));
  stopRecording = async (req: AuthenticatedRequest, res: Response) => this.respond(res, async () => recordingResponse(await this.service.stopRecording(this.requireUser(req), String(req.params.id))));
  snapshot = async (req: AuthenticatedRequest, res: Response) => this.respond(res, async () => await this.service.captureSnapshot(this.requireUser(req), String(req.params.id)), 201);
  analyze = async (req: AuthenticatedRequest, res: Response) => this.respond(res, async () => analysisResponse(await this.service.requestAnalysis(this.requireUser(req), String(req.params.id), AnalysisSchema.parse(req.body))), 202);
  listAnalyses = async (req: AuthenticatedRequest, res: Response) => this.respond(res, async () => ({ analyses: (await this.service.listAnalyses(this.requireUser(req), String(req.params.id), this.limit(req.query.limit))).map(analysisResponse) }));
  getAnalysis = async (req: AuthenticatedRequest, res: Response) => this.respond(res, async () => analysisResponse(await this.service.getAnalysis(this.requireUser(req), String(req.params.id))));

  webhook = async (req: AuthenticatedRequest & { rawBody?: Buffer }, res: Response) => this.respond(res, async () => {
    if (!req.rawBody) throw new AppError(400, "LiveKit webhook body was unavailable", { code: "realtime_media_webhook_invalid" });
    await this.service.acceptWebhook(req.rawBody.toString("utf8"), req.get("Authorization"));
    return { accepted: true };
  });

  private requireUser(req: AuthenticatedRequest): string {
    if (!req.userId) throw new AppError(401, "Authentication is required", { code: "authentication_required" });
    return req.userId;
  }

  private limit(value: unknown): number {
    return LimitSchema.parse(value ?? 50);
  }

  private async respond(res: Response, operation: () => Promise<unknown>, status = 200) {
    res.setHeader("Cache-Control", "private, no-store");
    try {
      res.status(status).json(await operation());
    } catch (error) {
      if (error instanceof z.ZodError) {
        res.status(400).json({ error: "Realtime media request was invalid", code: "realtime_media_request_invalid", status: 400 });
        return;
      }
      if (error instanceof AppError) {
        res.status(error.statusCode).json(error.toJSON());
        return;
      }
      res.status(500).json({ error: "Realtime media request failed", code: "realtime_media_failed", status: 500 });
    }
  }
}

function sessionResponse(session: RealtimeMediaSession) {
  const { id, userId, deviceId, sourceId, profileId, transport, state, revision, provider, leaseExpiresAt, maximumEndsAt, failureCode, createdAt, updatedAt } = session;
  return { id, userId, deviceId, sourceId, profileId, transport, state, revision, provider, leaseExpiresAt, maximumEndsAt, failureCode, createdAt, updatedAt };
}

function recordingResponse(recording: RealtimeMediaRecording) {
  const { id, userId, sessionId, state, revision, mediaId, interrupted, expiresAt, failureCode, createdAt, updatedAt } = recording;
  return { id, userId, sessionId, state, revision, mediaId, interrupted, expiresAt, failureCode, createdAt, updatedAt };
}

function analysisResponse(analysis: RealtimeMediaAnalysis) {
  const { id, userId, sessionId, state, prompt, frameCount, retainEvidence, conversationId, runId, failureCode, createdAt, updatedAt } = analysis;
  return { id, userId, sessionId, state, prompt, frameCount, retainEvidence, conversationId, runId, failureCode, createdAt, updatedAt };
}
