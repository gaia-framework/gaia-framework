import type { Request, Response } from 'express';
import { DesktopViewProvider } from './WorkspaceDesktopVideoResponse.js';
import { inject, injectable, optional } from 'inversify';
import type { z } from 'zod';
import { HumanAuthorizationSessionUnavailableError, type HumanAuthorizationSession } from '../../../../../shared/application/services/authorization/HumanAuthorizationSessionLookup.js';
import type { AuthenticatedRequest } from '../../../../../shared/types/authTypes.js';
import type { WorkspaceCommandResponse } from '../../../../../shared/utils/workspaceCommandResult.js';
import { WorkspaceGuiControlError } from '../../../domain/models/WorkspaceGuiControl.js';
import { WorkspaceGuiHumanAccessError, WorkspaceGuiHumanService, type WorkspaceGuiHumanState } from '../../../application/services/gui/WorkspaceGuiHumanService.js';
import {
  workspaceGuiDragSampleSchema, workspaceGuiControlRequestSchema, workspaceGuiInputRequestSchema, workspaceGuiResultRequestSchema,
  workspaceGuiScreenshotRequestSchema, workspaceGuiViewSchema, workspaceGuiViewQuerySchema
} from '../requests/WorkspaceGuiRequestSchemas.js';

@injectable()
export class WorkspaceGuiController {
  constructor(@inject(WorkspaceGuiHumanService) private readonly gui: WorkspaceGuiHumanService,
    @inject(DesktopViewProvider) @optional() private readonly videoProvider?: DesktopViewProvider) { }
  private readonly videoViewers = new Map<string, number>();

  inspect(req: Request, res: Response): Promise<void> {
    return this.handle(req, res, workspaceGuiViewQuerySchema, req.query,
      async (session, body, signal) => stateDto(await this.gui.inspect(String(req.params.runId), session,
        { ...body, generation: Number(body.generation) }, signal)));
  }

  performance(req: Request, res: Response): Promise<void> {
    return this.handle(req, res, workspaceGuiViewSchema, req.body, (session, view, signal) =>
      this.gui.performance(String(req.params.runId), session, view, signal));
  }

  control(req: Request, res: Response): Promise<void> {
    return this.handle(req, res, workspaceGuiControlRequestSchema, req.body, async (session, body, signal) =>
      stateDto(await this.gui.control(String(req.params.runId), session, body, body.expectedRevision, body.target, signal)));
  }

  input(req: Request, res: Response): Promise<void> {
    return this.handle(req, res, workspaceGuiInputRequestSchema, req.body, async (session, body, signal) => {
      const result = await this.gui.input(String(req.params.runId), session, body, body.expectedRevision,
        { ...body.input, operationId: body.operationId }, signal);
      if (result.controlRevision !== undefined) res.setHeader('X-GAIA-Control-Revision', result.controlRevision);
      return commandDto(result);
    });
  }

  dragSample(req: Request, res: Response): Promise<void> {
    return this.handle(req, res, workspaceGuiDragSampleSchema, req.body, (session, body, signal) =>
      this.gui.dragSample(String(req.params.runId), session, body, body, signal));
  }

  result(req: Request, res: Response): Promise<void> {
    return this.handle(req, res, workspaceGuiResultRequestSchema, req.body, async (session, body, signal) => {
      const result = body.source === 'pending'
        ? await this.gui.pendingResult(String(req.params.runId), session, body, body.expectedRevision, signal, body.cancelIfUndelivered)
        : await this.gui.result(String(req.params.runId), session, body, body.epoch,
          { ...body.input, operationId: body.operationId }, signal, body.cancelIfUndelivered, body.admissionRevision);
      if (!result) throw new WorkspaceGuiControlError('input_unresolved');
      return commandDto(result);
    });
  }

  async video(req: Request, res: Response): Promise<void> {
    const lifetime = new AbortController();
    const close = () => lifetime.abort();
    res.once('close', close);
    res.setHeader('Cache-Control', 'no-store');
    try {
      const session = verifiedSession(req as AuthenticatedRequest), parsed = workspaceGuiViewSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ code: 'workspace_gui_request_invalid' });
        return;
      }
      const workspaceId = String(req.params.runId);
      const inspect = () => this.gui.inspect(workspaceId, session, parsed.data, lifetime.signal);
      const { binding, profileId } = await inspect();
      const provider = this.videoProvider?.forProfile?.(profileId) ?? this.videoProvider;
      if (res.destroyed || lifetime.signal.aborted) return;
      const video = desktopVideoOptions(req, provider?.provider === 'livekit');
      if (!video) {
        res.status(406).json({ code: 'desktop_transport_unavailable' });
        return;
      }

      const { frameRate, localCursor } = video;
      const authorizeRate = async () => {
        if (frameRate !== 60) return inspect();
        const performance = await this.gui.performance(workspaceId, session, parsed.data, lifetime.signal);
        if (!performance.supports60) throw new WorkspaceGuiHumanAccessError('desktop_frame_rate_unavailable');
      };
      if (frameRate === 60) await authorizeRate();
      const count = this.videoViewers.get(session.userId) ?? 0;
      if (!provider || count >= 4) throw new WorkspaceGuiHumanAccessError('workspace_gui_unavailable');
      this.videoViewers.set(session.userId, count + 1);
      try {
        await provider.open(res, {
          binding: { ...binding, frameRate, ...(localCursor && { localCursor: true }) },
          vp8ContentType: video.type,
          expiresAt: session.accessExpiresAt,
          revalidate: authorizeRate,
          requireWaitAuthority: () => this.gui.requireVideoWaitAuthority(binding, session, lifetime.signal),
          lifetime,
        });
      } finally {
        const remaining = (this.videoViewers.get(session.userId) ?? 1) - 1;
        if (remaining) this.videoViewers.set(session.userId, remaining);
        else this.videoViewers.delete(session.userId);
      }
    } catch (error) {
      if (!res.destroyed && !res.headersSent) sendGuiError(error, res);
      else if (!res.destroyed) res.end();
    } finally {
      lifetime.abort();
      res.off('close', close);
    }
  }

  screenshot(req: Request, res: Response): Promise<void> {
    return this.handle(req, res, workspaceGuiScreenshotRequestSchema, req.body, async (session, body, signal) => {
      const result = await this.gui.screenshot(String(req.params.runId), session, body, body.operationId, signal);
      const payload = result.payload;
      if (!result.success || !payload || typeof payload !== 'object' || !('image' in payload)
        || typeof payload.image !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(payload.image)
        || payload.image.length > 16_777_216) throw new WorkspaceGuiHumanAccessError('workspace_gui_unavailable');
      return { image: payload.image, mimeType: 'image/png' };
    });
  }

  private async handle<TSchema extends z.ZodType>(req: Request, res: Response, schema: TSchema, raw: unknown,
    invoke: (session: HumanAuthorizationSession, body: z.output<TSchema>, signal: AbortSignal) => Promise<unknown>): Promise<void> {
    const abort = new AbortController();
    res.setHeader('Cache-Control', 'no-store');
    const disconnected = () => { if (!res.writableEnded) abort.abort(new Error('GUI request disconnected')); };
    req.once('aborted', disconnected);
    res.once('close', disconnected);
    if (req.aborted || res.destroyed) disconnected();
    try {
      const session = verifiedSession(req as AuthenticatedRequest);
      const parsed = schema.safeParse(raw);
      if (!parsed.success) {
        res.status(400).json({ code: 'workspace_gui_request_invalid' });
        return;
      }
      const result = await invoke(session, parsed.data, abort.signal);
      if (!res.destroyed) {
        res.setHeader('Cache-Control', 'no-store');
        res.json(result);
      }
    } catch (error) {
      if (!res.destroyed && !abort.signal.aborted) sendGuiError(error, res);
    } finally {
      req.off('aborted', disconnected);
      res.off('close', disconnected);
    }
  }
}

const liveKitType = 'application/vnd.gaia.livekit+ndjson';
// The first representation is the historical default for an absent or wildcard Accept.
const videoModes = ([12, 30, 60] as const).flatMap(frameRate => [false, true].map(localCursor => ({
  type: 'application/vnd.gaia.vp8; fps=' + frameRate + (localCursor ? '; cursor=local' : ''),
  frameRate,
  localCursor,
})));

function desktopVideoOptions(req: Request, liveKit: boolean) {
  if (liveKit && !(req.accepts().some(type => type.toLowerCase() === liveKitType) && req.accepts(liveKitType))) {
    return undefined;
  }

  // The SDK carries its encoder and cursor preferences on the VP8 range for either transport.
  const preferred = req.accepts(videoModes.map(mode => mode.type));
  const selected = videoModes.find(mode => mode.type === preferred) ?? (liveKit ? videoModes[0] : undefined);
  if (selected?.frameRate !== 12 || liveKit) return selected;

  // Preserve the original 12 fps Content-Type unless the client prefers the explicit parameter.
  const implicit = selected.type.replace('; fps=12', '');
  return { ...selected, type: req.accepts(implicit, selected.type) || selected.type };
}

function verifiedSession(req: AuthenticatedRequest): HumanAuthorizationSession {
  const version: unknown = req.user?.authSessionVersion ?? 0;
  if (!isHumanBearerRequest(req) || !req.userId || !req.sessionId
    || !req.accessExpiresAt || typeof version !== 'number' || !Number.isSafeInteger(version) || version < 0) {
    throw new HumanAuthorizationSessionUnavailableError();
  }
  return {
    userId: req.userId, sessionId: req.sessionId, authSessionVersion: version,
    accessExpiresAt: req.accessExpiresAt.getTime()
  };
}

function isHumanBearerRequest(req: AuthenticatedRequest): boolean {
  return req.authType === 'bearer' && req.userType !== 'service' && !req.actorServiceUserId;
}

function stateDto(state: WorkspaceGuiHumanState) {
  const { binding, control } = state;
  return {
    workspaceId: binding.workspaceId, parentRunId: binding.parentRunId, generation: binding.generation,
    control: control ? {
      revision: control.revision, epoch: control.epoch,
      controller: control.controller.kind === 'run' ? { kind: 'run' as const }
        : { kind: 'human' as const, currentView: control.controller.sessionId === state.controllerId },
      pendingInput: control.pendingInput ? { commandId: control.pendingInput.commandId, action: control.pendingInput.action } : null
    } : null
  };
}

function commandDto(response: WorkspaceCommandResponse) {
  return { commandId: response.id, action: response.action, success: response.success };
}

function sendGuiError(error: unknown, res: Response): void {
  res.setHeader('Cache-Control', 'no-store');
  if (error instanceof HumanAuthorizationSessionUnavailableError) {
    res.status(401).json({ code: 'workspace_gui_session_inactive' });
    return;
  }
  if (error instanceof WorkspaceGuiHumanAccessError) {
    const status = { desktop_frame_rate_unavailable: 406, workspace_not_found: 404, workspace_gui_binding_stale: 409, workspace_gui_unavailable: 503 };
    res.status(status[error.code]).json({ code: error.code });
    return;
  }
  if (error instanceof WorkspaceGuiControlError) {
    let status = 409;
    if (error.code === 'receipt_unavailable') status = 503;
    else if (error.code === 'invalid_control') status = 400;
    res.status(status).json({ code: `workspace_gui_${error.code}` });
    return;
  }
  res.status(503).json({ code: 'workspace_gui_unavailable' });
}
