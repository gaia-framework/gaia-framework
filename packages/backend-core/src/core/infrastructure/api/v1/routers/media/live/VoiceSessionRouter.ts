import express, { type Response } from 'express';
import type { AuthenticatedRequest } from '../../../../../../../shared/types/authTypes.js';
import { inject, injectable } from 'inversify';
import CoreTypes from '../../../../../di/types.js';
import { VoiceModelCatalogService } from '../../../../../../application/services/voice/session/VoiceModelCatalogService.js';
import { VoiceSessionAppService } from '../../../../../../application/services/voice/session/VoiceSessionAppService.js';
import { VoiceCompanionService } from '../../../../../../application/services/voice/companion/VoiceCompanionService.js';
import { AppError } from '../../../../../../../shared/types/errorTypes.js';
import { pipeline } from 'node:stream/promises';
import { respondWithDirection } from '../../../controllers/CompanionDecisionHttp.js';
import { VoiceRecordingExportService } from '../../../../../../application/services/voice/recordings/VoiceRecordingExportService.js';
import { createVoiceRecordingZip } from '../../../../../services/voice/recordings/VoiceRecordingZip.js';
import { VoiceRequestConflictError } from '../../../../../../domain/errors/VoiceRequestConflictError.js';
import {
  VoiceCompanionRequestSchema,
  VoiceRequestCancelRequestSchema,
  VoiceRequestClarificationRequestSchema,
  VoiceSessionListRequestSchema,
  VoiceTaskClarificationRequestSchema,
} from '../../../requests/voice/VoiceSessionHttpRequestSchemas.js';

@injectable()
export class VoiceSessionRouter {
  readonly router = express.Router();

  constructor(
    @inject(CoreTypes.VoiceModelCatalogService) catalog: VoiceModelCatalogService,
    @inject(CoreTypes.VoiceSessionAppService) private readonly sessions: VoiceSessionAppService,
    @inject(CoreTypes.VoiceRecordingExportService) private readonly exports: VoiceRecordingExportService,
    @inject(CoreTypes.VoiceCompanionService) private readonly companion: VoiceCompanionService
  ) {
    this.router.get('/models', (_req, res) => {
      res.json({ protocolVersions: [1], models: catalog.list() });
    });
    this.router.get('/sessions', (req, res) => {
      void this.list(req, res);
    });
    this.router.get('/sessions/:sessionId', (req, res) => {
      void this.read(req, res, false);
    });
    this.router.get('/sessions/:sessionId/recordings', (req, res) => {
      void this.read(req, res, true);
    });
    this.router.get('/sessions/:sessionId/entries/:entryId/replay', (req, res) => {
      void this.replay(req, res);
    });
    this.router.get('/sessions/:sessionId/recordings/export', (req, res) => {
      void this.export(req, res);
    });
    this.router.post('/sessions/:sessionId/images', (req, res) => {
      void this.uploadImage(req, res);
    });
    this.router.post('/sessions/:sessionId/companion-direction', (req, res) => {
      void respondWithDirection(req, res, VoiceCompanionRequestSchema, 'voice',
        (userId, input, signal) => this.companion.decide(req.params.sessionId, userId, input, signal));
    });
    this.router.post('/sessions/:sessionId/tasks/:taskId/clarifications', (req, res) => {
      void this.clarify(req, res);
    });
    this.router.post('/sessions/:sessionId/requests/:requestId/clarifications', (req, res) => {
      void this.requestCommand(req, res, 'clarification');
    });
    this.router.post('/sessions/:sessionId/requests/:requestId/cancel', (req, res) => {
      void this.requestCommand(req, res, 'cancel');
    });
  }

  private async requestCommand(req: AuthenticatedRequest, res: Response, kind: 'clarification' | 'cancel'): Promise<void> {
    try {
      if (!req.userId)
        throw new AppError(401, 'Unauthorized');

      const parsed = kind === 'clarification'
        ? VoiceRequestClarificationRequestSchema.safeParse(req.body)
        : VoiceRequestCancelRequestSchema.safeParse(req.body);
      if (!parsed.success)
        throw new AppError(422, 'A current request revision and valid command are required.');

      const result = await this.sessions.requestCommand(String(req.params.sessionId), req.userId, String(req.params.requestId),
        { kind, ...parsed.data });
      res.status(202).json(result);
    } catch (error) {
      if (error instanceof VoiceRequestConflictError) {
        res.status(409).json({
          error: error.message,
          code: 'voice_request_stale',
          current: error.current,
          details: { current: error.current }
        });

        return;
      }

      res.status(error instanceof AppError ? error.statusCode : 500).json({
        error: error instanceof AppError
          && error.statusCode < 500
          ? error.message : 'Unable to update this voice request.'
      });
    }
  }

  private async list(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      if (!req.userId)
        throw new AppError(401, 'Unauthorized');

      const parsed = VoiceSessionListRequestSchema.safeParse(req.query);
      if (!parsed.success) {
        throw new AppError(422, 'A conversation and valid call cursor are required.');
      }

      const { conversationId, before } = parsed.data;
      res.setHeader('Cache-Control', 'no-store');
      res.json(await this.sessions.list(conversationId, req.userId, before, parsed.data.pendingOnly === 'true'));
    } catch (error) {
      res.status(error instanceof AppError ? error.statusCode : 500).json({
        error: error instanceof AppError
          && error.statusCode < 500 ? error.message : 'Unable to list voice sessions'
      });
    }
  }

  private async clarify(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      if (!req.userId)
        throw new AppError(401, 'Unauthorized');

      const parsed = VoiceTaskClarificationRequestSchema.safeParse(req.body);
      if (!parsed.success)
        throw new AppError(422, 'A current question and an answer up to 6000 characters are required.');

      await this.sessions.answerTaskClarification(String(req.params.sessionId), req.userId, String(req.params.taskId), parsed.data);

      res.status(202).json({ status: 'accepted' });
    } catch (error) {
      res.status(error instanceof AppError ? error.statusCode : 500).json({
        error: error instanceof AppError
          && error.statusCode < 500
          ? error.message : 'Unable to submit clarification.'
      });
    }
  }

  private async export(req: AuthenticatedRequest, res: Response): Promise<void> {
    const controller = new AbortController();

    const closed = () => controller.abort();

    res.once('close', closed);
    let release: (() => void) | undefined;

    try {
      if (!req.userId)
        throw new AppError(401, 'Unauthorized');

      const kind = req.query.kind ?? 'full_call';

      if (kind !== 'full_call' && kind !== 'assistant')
        throw new AppError(422, 'Invalid recording selection.');

      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(900_000)]);
      const recording = await this.exports.open(String(req.params.sessionId), req.userId, kind, signal);
      release = recording.release;
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="${recording.fileName}"`);
      res.setHeader('Cache-Control', 'no-store');

      await pipeline(createVoiceRecordingZip(recording, signal), res, { signal });
    } catch (error) {
      if (!res.headersSent && !res.destroyed)
        res.status(error instanceof AppError ? error.statusCode : 503)
          .json({ error: error instanceof AppError ? error.message : 'Recording export failed.' });
      else if (!res.destroyed)
        res.destroy();
    } finally {
      release?.();
      res.off('close', closed);
    }
  }

  private async read(req: AuthenticatedRequest, res: Response, recordings: boolean): Promise<void> {
    try {
      const userId = req.userId;

      if (!userId) {
        res.status(401).json({ error: 'Unauthorized' });

        return;
      }

      const sessionId = String(req.params.sessionId);
      res.setHeader('Cache-Control', 'no-store');
      res.json(recordings ? await this.sessions.getRecordings(sessionId, userId)
        : await this.sessions.get(sessionId, userId));
    } catch (error) {
      res.status(error instanceof AppError ? error.statusCode : 500).json({
        error: error instanceof AppError
          && error.statusCode < 500 ? error.message : 'Unable to read voice session'
      });
    }
  }

  private async replay(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      if (!req.userId)
        throw new AppError(401, 'Unauthorized');

      res.setHeader('Cache-Control', 'no-store');
      res.json(await this.sessions.getEntryReplay(String(req.params.sessionId), String(req.params.entryId), req.userId));
    } catch (error) {
      res.status(error instanceof AppError ? error.statusCode : 500).json({
        error: error instanceof AppError
          && error.statusCode < 500 ? error.message : 'Unable to read voice recording'
      });
    }
  }

  private async uploadImage(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      if (!req.userId) {
        res.status(401).json({ error: 'Unauthorized' });

        return;
      }

      if (typeof req.body?.dataUrl !== 'string')
        throw new AppError(422, 'Image data is required.');

      res.status(201).json(await this.sessions.uploadImage(String(req.params.sessionId), req.userId, req.body.dataUrl));
    } catch (error) {
      res.status(error instanceof AppError ? error.statusCode : 500).json({
        error: error instanceof AppError
          && error.statusCode < 500 ? error.message : 'Unable to upload voice image'
      });
    }
  }
}
