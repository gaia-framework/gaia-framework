import { inject, injectable } from "inversify";
import { RunInspectionService } from '../../../../../application/services/runs/RunInspectionService.js';
import { recordTelemetry } from '../../../../../domain/ports/metrics/recordTelemetry.js';
import type { MetricsService } from '../../../../../domain/ports/metrics/MetricsService.js';
import { ConversationInspectionId, ConversationInspectionQuery, ExperienceSchema, FeedbackSchema, RunInspectionIdSchema } from '../../requests/runs/RunInspectionRequestSchema.js';
import { RunAppService } from "../../../../../application/services/runs/RunAppService.js";
import CoreTypes from "../../../../di/types.js";
import { AuthenticatedRequest } from "../../../../../../shared/types/authTypes.js";
import { Response } from "express";
import { ExtendRunPolicyRequestSchema, ExtendSharedBudgetRequestSchema } from '../../requests/runs/ExtendRunBudgetRequestSchema.js';
import { RunEventBus } from "../../../../../domain/services/runs/RunEventBus.js";
import { RunEvent } from "../../../../../domain/models/runs/RunEvent.js";
import { LoggerService } from "../../../../../../index.js";
import { RunSseConnectionTracker } from "../../../../../domain/services/runs/RunSseConnectionTracker.js";
import { RunEventTimingTracker } from "../../../../../domain/services/runs/RunEventTimingTracker.js";
import { ConfigService } from "@gaia-framework/config";
import { hashTelemetryIdentifier, resolveRequestClientClass } from "../../../../services/telemetry/TelemetryContextUtils.js";
import { RunApprovalDecisionAuditInput } from "../../../../../domain/services/runs/RunApprovalService.js";
import {
  NOOP_RUN_STREAM_OBSERVABILITY_RECORDER,
  RunStreamObservabilityRecorder,
} from "../../../../../domain/services/runs/RunStreamObservabilityRecorder.js";
import { classifyAIExecutionFailure } from "../../../../../domain/errors/AIExecutionFailure.js";
import { AppError } from "../../../../../../shared/types/errorTypes.js";
import { CreateRunRequestSchema } from "../../requests/runs/CreateRunRequestSchema.js";
import { ActiveRunsOnlyQuerySchema, HasSubagentsQuerySchema } from "../../requests/runs/ListRunsRequestSchema.js";
import type { MessageContentInput } from "../../../../../domain/models/messages/Message.js";
import type { ResolvedRunExecutionSettings } from '../../../../../domain/models/runs/RunExecutionSettings.js';

// The admission guard belongs to the worker snapshot, including after a policy extension.
function publicExecutionResult<T extends { settings?: ResolvedRunExecutionSettings }>(result: T) {
  if (!result.settings) return result;
  const { version, durable, maxToolCallRounds, maxDurationMs, deadlineAt, budget, context } = result.settings;

  return { ...result, settings: { version, durable, maxToolCallRounds, maxDurationMs, deadlineAt, budget, context } };
}

type FlushableResponse = Response & {
  flush?: () => void;
  flushHeaders?: () => void;
};

function requestedEventCursor(parsedAfterQuery: number | undefined, parsedLastEventId: number | undefined) {
  if (Number.isFinite(parsedAfterQuery)) return parsedAfterQuery;
  if (Number.isFinite(parsedLastEventId)) return parsedLastEventId;
  return undefined;
}

@injectable()
export class RunsController {
  constructor(
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(CoreTypes.RunAppService) private readonly runAppService: RunAppService,
    @inject(CoreTypes.RunEventBus) private readonly runEventBus: RunEventBus,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.RunSseConnectionTracker)
    private readonly runSseConnectionTracker: RunSseConnectionTracker,
    @inject(CoreTypes.RunEventTimingTracker)
    private readonly runEventTimingTracker: RunEventTimingTracker,
    @inject(CoreTypes.RunStreamObservabilityRecorder)
    private readonly streamObservabilityRecorder: RunStreamObservabilityRecorder = NOOP_RUN_STREAM_OBSERVABILITY_RECORDER,
    @inject(RunInspectionService) private readonly inspection?: RunInspectionService,
    @inject(CoreTypes.MetricsService) private readonly runMetrics?: MetricsService,
  ) { }

  async createRun(req: AuthenticatedRequest, res: Response) {
    const startedAt = Date.now();
    const userId = req.userId;

    if (!userId) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    const parsedRequest = CreateRunRequestSchema.safeParse(req.body);

    if (!parsedRequest.success) {
      return res.status(400).json({
        code: "invalid_run_request",
        message: "The Run request is invalid.",
        retryable: false,
      });
    }

    const conversationId = parsedRequest.data.conversationId;
    const dto = {
      ...parsedRequest.data,
      content: parsedRequest.data.content as MessageContentInput[],
      userId,
    };

    try {
      const ownerTurn = req.authType === 'bearer' && !req.actorServiceUserId &&
        (req.principalClass === 'end_user' || req.principalClass === 'admin_user') &&
        (this.configService.getOptionalBoolean('memory.consolidation.enabled') || this.configService.getOptionalBoolean('adaptiveIdentity.enabled'));
      const result = ownerTurn ? await this.runAppService.createRun(dto, true) : await this.runAppService.createRun(dto);

      this.loggerService.info("[RunsController] POST /runs completed", {
        userId,
        conversationId,
        runId: result.runId,
        triggerMessageId: result.triggerMessageId,
        durationMs: Date.now() - startedAt,
      });
      res.status(202).json(result);
    } catch (error) {
      if (error instanceof AppError) {
        const code = error.code ?? "run_creation_rejected";
        const message = error.expose
          ? error.message
          : "GAIA could not create this Run.";

        this.loggerService.warn("[RunsController] Run creation rejected", {
          code,
          category: "application_rejected",
          retryable: false,
          durationMs: Date.now() - startedAt,
        });

        return res.status(error.statusCode).json({ code, message, retryable: false });
      }

      const failure = classifyAIExecutionFailure(error);

      this.loggerService.warn("[RunsController] Run creation rejected", {
        code: failure.code,
        category: failure.category,
        retryable: failure.retryable,
        durationMs: Date.now() - startedAt,
      });
      res.status(failure.statusCode).json({
        code: failure.code,
        message: failure.message,
        retryable: failure.retryable,
      });
    }
  }

  async getRun(req: AuthenticatedRequest, res: Response) {
    const userId = req.userId as string | undefined;
    const runId = req.params.runId as string | undefined;

    if (!runId) return res.status(400).json({ error: "Run ID is required" });

    if (!userId) return res.status(401).json({ error: "Unauthorized" });

    const run = await this.runAppService.getRun(runId, userId);

    if (!run) return res.status(404).json({ error: "Run not found" });

    res.json(run);
  }

  async getRunToolResult(req: AuthenticatedRequest, res: Response) {
    if (!req.userId) return res.status(401).json({ error: 'Unauthorized' });

    if (!this.runAppService.getRunToolResult) return res.status(501).json({ error: 'Tool result retrieval is unavailable' });

    const result = await this.runAppService.getRunToolResult(
      String(req.params.runId), req.userId, String(req.params.checkpointId), String(req.params.providerCallId),
    );

    if (!result) return res.status(404).json({ error: 'Tool result not found' });

    return res.json(result);
  }

  private sampleRate() {
    if (!this.runMetrics || this.runMetrics.isEnabled?.() === false) return 0;

    return this.configService.getOptionalNumber('observability.runDiagnostics.clientSampleRate') ?? 0;
  }

  getExperienceConfig(req: AuthenticatedRequest, res: Response) {
    res.setHeader('Cache-Control', 'private, no-store');
    if (!req.userId) return res.status(401).json({ error: 'Unauthorized' });

    const sampleRate = this.sampleRate();

    return res.json({
      sampleRate,
      inspectionEnabled: !!this.inspection,
      conversationInspectionEnabled: !!this.inspection?.supportsConversations,
      coverageEnabled: sampleRate > 0,
    });
  }

  recordExperience(req: AuthenticatedRequest, res: Response) {
    if (!req.userId) return res.status(401).json({ error: 'Unauthorized' });

    const input = ExperienceSchema.safeParse(req.body);
    if (!input.success) return res.status(400).json({ error: 'Invalid client timings' });
    if (this.sampleRate() > 0) {
      const { platform, samples, coverage } = input.data;
      const count = (stage: string, outcome: string, amount: number) =>
        recordTelemetry(() => this.runMetrics?.incrementCounter('run_client_measurements_total', amount,
          { platform, stage, outcome }));

      for (const row of coverage ?? []) count(row.stage, row.outcome, row.count);

      for (const { stage, durationMs } of samples) {
        // Keep legacy samples out of the coverage denominator and numerator.
        if (coverage) count(stage, 'received', 1);
        recordTelemetry(() => this.runMetrics?.recordHistogram('run_client_experience_ms', durationMs, { platform, stage }));
      }
    }

    return res.json({ ok: true });
  }

  private feedbackEnabled() {
    return this.configService.getOptionalBoolean('observability.runDiagnostics.feedbackEnabled') ?? true;
  }

  async rateRun(req: AuthenticatedRequest, res: Response) {
    if (!req.userId) return res.status(401).json({ error: 'Unauthorized' });
    if (!this.feedbackEnabled()) return res.status(403).json({ error: 'Run feedback is disabled' });

    const id = RunInspectionIdSchema.safeParse(req.params.runId);
    const input = FeedbackSchema.safeParse(req.body);
    if (!id.success || !input.success) return res.status(400).json({ error: 'Invalid Run feedback' });

    if (!await this.inspection?.saveFeedback(req.userId, id.data, input.data))
      return res.status(404).json({ error: 'Completed Run not found' });

    const { rating, reason } = input.data;
    recordTelemetry(() => this.runMetrics?.incrementCounter('run_feedback_submissions_total', 1, {
      rating, reason: reason ?? 'unspecified',
    }));

    return res.json({ ok: true });
  }

  async inspectConversation(req: AuthenticatedRequest, res: Response) {
    res.setHeader('Cache-Control', 'private, no-store');

    if (!req.userId) return res.status(401).json({ error: 'Unauthorized' });

    const id = ConversationInspectionId.safeParse(req.params.conversationId);
    const query = ConversationInspectionQuery.safeParse(req.query);

    if (!id.success || !query.success) return res.status(400).json({ error: 'Invalid conversation or cursor' });

    if (!this.inspection?.supportsConversations)
      return res.status(501).json({ error: 'Conversation inspection is unavailable' });

    const result = await this.inspection.inspectConversation(req.userId, id.data, query.data.before);

    if (!result) return res.status(404).json({ error: 'Conversation or cursor not found' });

    return res.json(result);
  }

  async getRunInspection(req: AuthenticatedRequest, res: Response, sample = false) {
    res.setHeader('Cache-Control', 'private, no-store');

    if (!req.userId) return res.status(401).json({ error: 'Unauthorized' });

    const id = RunInspectionIdSchema.safeParse(req.params.runId);

    if (!id.success) return res.status(400).json({ error: 'Invalid Run ID' });

    if (!this.inspection) return res.status(501).json({ error: 'Run inspection is unavailable' });

    if (sample) {
      const evidence = await this.inspection.sample(req.userId, id.data);
      return evidence ? res.json(evidence) : res.status(404).json({ error: 'Run not found' });
    }

    const result = await this.inspection.inspect(req.userId, id.data);

    if (!result) return res.status(404).json({ error: 'Run not found' });

    return res.json({ ...result, feedbackEnabled: this.feedbackEnabled() });
  }

  async getRunExecutionStatus(req: AuthenticatedRequest, res: Response) {
    if (!req.userId) return res.status(401).json({ error: 'Unauthorized' });

    if (!this.runAppService.getRunExecutionStatus) return res.status(501).json({ error: 'Execution status is unavailable' });

    const result = await this.runAppService.getRunExecutionStatus(String(req.params.runId), req.userId);

    if (!result) return res.status(404).json({ error: 'Run not found' });

    return res.json(publicExecutionResult(result));
  }

  async extendBudget(req: AuthenticatedRequest, res: Response, scope: 'execution' | 'shared') {
    if (!req.userId) return res.status(401).json({ error: 'Unauthorized' });

    try {
      if (scope === 'execution') {
        const parsed = ExtendRunPolicyRequestSchema.safeParse(req.body);

        if (!parsed.success) return res.status(400).json({ code: 'invalid_request', error: 'Invalid execution policy extension' });

        if (!this.runAppService.extendExecutionPolicy) return res.status(501).json({ error: 'Policy changes are unavailable' });

        const revision = await this.runAppService.extendExecutionPolicy(String(req.params.runId), req.userId, parsed.data);

        return res.json(publicExecutionResult(revision));
      }

      const parsed = ExtendSharedBudgetRequestSchema.safeParse(req.body);

      if (!parsed.success) return res.status(400).json({ code: 'invalid_request', error: 'Invalid shared budget extension' });

      if (!this.runAppService.extendSharedBudget) return res.status(501).json({ error: 'Budget changes are unavailable' });

      return res.json(await this.runAppService.extendSharedBudget(String(req.params.runId), req.userId, parsed.data));
    } catch (error) {
      if (error instanceof AppError) return res.status(error.statusCode).json({ code: error.code, message: error.expose ? error.message : 'Budget extension failed.' });

      throw error;
    }
  }

  async resumeInterruptedRun(req: AuthenticatedRequest, res: Response) {
    if (!req.userId) return res.status(401).json({ error: 'Unauthorized' });

    if (!this.runAppService.resumeInterruptedRun) return res.status(501).json({ error: 'Run recovery is unavailable' });

    try {
      await this.runAppService.resumeInterruptedRun(String(req.params.runId), req.userId);

      return res.status(202).json({ runId: req.params.runId, status: 'queued' });
    } catch (error) {
      if (error instanceof AppError) {
        return res.status(error.statusCode).json({ code: error.code, message: error.expose ? error.message : 'Run recovery failed.' });
      }

      throw error;
    }
  }

  async listRuns(req: AuthenticatedRequest, res: Response) {
    const userId = req.userId as string | undefined;
    const conversationId = typeof req.query.conversationId === 'string' ? req.query.conversationId : undefined;
    const requestedLimit = typeof req.query.limit === 'string' ? Number(req.query.limit) : 50;

    if (!userId) return res.status(401).json({ error: 'Unauthorized' });

    if (!conversationId) return res.status(400).json({ error: 'conversationId is required', code: 'invalid_request' });

    if (!Number.isInteger(requestedLimit) || requestedLimit < 1 || requestedLimit > 200) {
      return res.status(400).json({ error: 'limit must be an integer between 1 and 200', code: 'invalid_request' });
    }

    const activeOnly = ActiveRunsOnlyQuerySchema.safeParse(req.query.activeOnly);
    if (!activeOnly.success) {
      return res.status(400).json({ error: 'activeOnly must be true or false', code: 'invalid_request' });
    }

    const subagentsQuery = HasSubagentsQuerySchema.safeParse(req.query.hasSubagents);
    if (!subagentsQuery.success) {
      return res.status(400).json({ error: 'hasSubagents must be true or false', code: 'invalid_request' });
    }
    const hasSubagents = subagentsQuery.data === undefined ? undefined : subagentsQuery.data === 'true';

    const runs = await this.runAppService.listRuns(
      conversationId, userId, requestedLimit, hasSubagents, activeOnly.data === 'true',
    );

    res.json({ runs });
  }

  async getRunRecovery(req: AuthenticatedRequest, res: Response) {
    const userId = req.userId as string | undefined;
    const runId = req.params.runId as string | undefined;

    if (!runId) return res.status(400).json({ error: "Run ID is required" });

    if (!userId) return res.status(401).json({ error: "Unauthorized" });

    const recovery = await this.runAppService.getRunRecovery(runId, userId);

    if (!recovery) return res.status(404).json({ error: "Run not found" });

    res.json(recovery);
  }

  async getRunEvents(req: AuthenticatedRequest, res: Response) {
    const userId = req.userId as string | undefined;
    const runId = req.params.runId as string | undefined;
    const sseRes = res as FlushableResponse;

    const afterQueryRaw = Array.isArray(req.query.after)
      ? req.query.after[0]
      : req.query.after;
    const lastEventIdRaw = req.get("Last-Event-ID");

    const parsedAfterQuery =
      afterQueryRaw !== undefined ? Number(afterQueryRaw) : undefined;
    const parsedLastEventId =
      lastEventIdRaw !== undefined ? Number(lastEventIdRaw) : undefined;

    const requestedAfter = requestedEventCursor(parsedAfterQuery, parsedLastEventId);
    // Event IDs are positive integers. Preserve finite cursor acceptance without
    // treating fractional or negative input as a missing event during replay.
    const after = Math.max(0, Math.floor(requestedAfter ?? 0));

    if (!runId) {
      return res.status(400).json({ error: "Run ID is required" });
    }

    if (!userId) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    const run = await this.runAppService.getRun(runId, userId);

    if (!run) {
      return res.status(404).json({ error: "Run not found" });
    }

    const unregisterSseConnection = this.runSseConnectionTracker.register(runId);

    this.loggerService.info("[RunsController] SSE client connected", {
      runId,
      userId,
      after: after ?? 0,
      afterSource: Number.isFinite(parsedAfterQuery)
        ? "query"
        : Number.isFinite(parsedLastEventId)
          ? "last-event-id"
          : "none"
    });

    sseRes.setHeader("Content-Type", "text/event-stream");
    sseRes.setHeader("Cache-Control", "no-cache, no-transform");
    sseRes.setHeader("Connection", "keep-alive");
    sseRes.setHeader("X-Accel-Buffering", "no");
    sseRes.flushHeaders?.();

    sseRes.write("retry: 3000\n\n");
    sseRes.flush?.();

    let closed = false;
    let lastSequence = after;
    let replayComplete = false;
    const pendingLiveEvents: RunEvent[] = [];

    const isTerminalEvent = (type: string) => {
      return (
        type === "run.completed" ||
        type === "run.cancelled" ||
        type === "run.failed" ||
        type === "error"
      );
    };

    const writeEvent = async (event: RunEvent): Promise<boolean> => {
      if (closed) {
        return true;
      }

      if (event.sequence <= lastSequence) {
        return false;
      }

      if (event.sequence !== lastSequence + 1) {
        this.loggerService.warn("[RunsController] Closing Run stream for recovery before a sequence gap", {
          runId,
          lastSequence,
          receivedSequence: event.sequence,
        });

        return true;
      }

      const deliveryEvent = await this.runAppService.resolveRunEventForDelivery(event);
      const serializedPayload = JSON.stringify(deliveryEvent.payload);

      sseRes.write(`id: ${deliveryEvent.sequence}\nevent: ${deliveryEvent.type}\ndata: ${serializedPayload}\n\n`);
      sseRes.flush?.();

      const appendCompletedAt = this.runEventTimingTracker.getAppendCompletedAt(
        runId,
        event.sequence,
      );

      this.streamObservabilityRecorder.observe({
        runId,
        sequence: event.sequence,
        eventType: event.type,
        stage: "sse_write",
        transport: "sse",
        source: "api",
        durationMs: Date.now() - (appendCompletedAt ?? new Date(event.createdAt).getTime()),
        bytes: Buffer.byteLength(serializedPayload),
      });

      lastSequence = event.sequence;

      return isTerminalEvent(deliveryEvent.type);
    };

    let heartbeat: NodeJS.Timeout | undefined;
    let unsubscribe: (() => void) | undefined;

    const cleanup = () => {
      if (closed) {
        return;
      }

      closed = true;

      if (heartbeat) {
        clearInterval(heartbeat);
      }

      try {
        unsubscribe?.();
      } catch {
        // no-op
      }

      this.loggerService.info("[RunsController] SSE client disconnected", {
        runId,
        userId,
        lastSequence
      });

      unregisterSseConnection();

      try {
        sseRes.end();
      } catch {
        // no-op
      }
    };

    req.on("close", cleanup);

    heartbeat = setInterval(() => {
      if (closed) {
        return;
      }

      try {
        sseRes.write(`: keep-alive ${Date.now()}\n\n`);
        sseRes.flush?.();
      } catch {
        // no-op
      }
    }, 15000);

    let liveDeliveryChain = Promise.resolve();

    unsubscribe = await this.runEventBus.subscribe(runId, (event) => {
      if (closed) {
        return;
      }

      if (event.sequence <= lastSequence) {
        return;
      }

      if (!replayComplete) {
        pendingLiveEvents.push(event);

        return;
      }

      liveDeliveryChain = liveDeliveryChain
        .then(async () => {
          const shouldClose = await writeEvent(event);

          if (shouldClose) cleanup();
        })
        .catch((_error) => {
          this.loggerService.warn("[RunsController] Failed to prepare Run event for delivery", {
            runId,
            sequence: event.sequence,
            category: "media_delivery_failed",
          });
          cleanup();
        });
    });

    const replayEvents = await this.runAppService.getRunEvents(runId, userId, lastSequence);

    this.loggerService.info("[RunsController] Replaying persisted run events", {
      runId,
      count: replayEvents.length,
      after: lastSequence
    });

    for (const event of replayEvents) {
      const shouldClose = await writeEvent(event);

      if (shouldClose) {
        cleanup();

        return;
      }
    }

    if (pendingLiveEvents.length > 0) {
      this.loggerService.info("[RunsController] Flushing buffered live events after replay", {
        runId,
        count: pendingLiveEvents.length
      });
    }

    while (pendingLiveEvents.length > 0) {
      const bufferedBatch = pendingLiveEvents.splice(0).sort((a, b) => a.sequence - b.sequence);

      for (const event of bufferedBatch) {
        const shouldClose = await writeEvent(event);

        if (shouldClose) {
          cleanup();

          return;
        }
      }
    }

    replayComplete = true;
  }

  async getRunResult(req: AuthenticatedRequest, res: Response) {
    const userId = req.userId as string | undefined;
    const runId = req.params.runId as string | undefined;

    if (!runId) return res.status(400).json({ error: "Run ID is required" });

    if (!userId) return res.status(401).json({ error: "Unauthorized" });

    const result = await this.runAppService.getRunResult(runId, userId);

    if (!result) return res.status(404).json({ error: "Result not found" });

    res.json(result);
  }

  async cancelRun(req: AuthenticatedRequest, res: Response) {
    const userId = req.userId as string | undefined;
    const runId = req.params.runId as string | undefined;

    if (!runId) return res.status(400).json({ error: "Run ID is required" });

    if (!userId) return res.status(401).json({ error: "Unauthorized" });

    try {
      const result = await this.runAppService.cancelRun(runId, userId);
      res.json(result);
    } catch (error: any) {
      res.status(400).json({ error: error.message });
    }
  }

  async approveRunApproval(req: AuthenticatedRequest, res: Response) {
    const userId = req.userId as string | undefined;
    const runId = req.params.runId as string | undefined;
    const approvalRequestId = req.params.approvalRequestId as string | undefined;

    if (!runId) return res.status(400).json({ error: "Run ID is required" });

    if (!approvalRequestId) return res.status(400).json({ error: "Approval request ID is required" });

    if (!userId) return res.status(401).json({ error: "Unauthorized" });

    try {
      await this.runAppService.approveRunApproval(runId, approvalRequestId, userId, this.buildApprovalDecisionAudit(req));
      res.status(202).json({ status: "approved" });
    } catch (error: any) {
      res.status(400).json({ error: error.message });
    }
  }

  async rejectRunApproval(req: AuthenticatedRequest, res: Response) {
    const userId = req.userId as string | undefined;
    const runId = req.params.runId as string | undefined;
    const approvalRequestId = req.params.approvalRequestId as string | undefined;

    if (!runId) return res.status(400).json({ error: "Run ID is required" });

    if (!approvalRequestId) return res.status(400).json({ error: "Approval request ID is required" });

    if (!userId) return res.status(401).json({ error: "Unauthorized" });

    try {
      await this.runAppService.rejectRunApproval(runId, approvalRequestId, userId, this.buildApprovalDecisionAudit(req));
      res.status(202).json({ status: "rejected" });
    } catch (error: any) {
      res.status(400).json({ error: error.message });
    }
  }

  private buildApprovalDecisionAudit(req: AuthenticatedRequest): RunApprovalDecisionAuditInput {
    return {
      source: "http",
      clientClass: resolveRequestClientClass(req),
      userAgentHash: hashTelemetryIdentifier(req.get("user-agent")),
      ipHash: hashTelemetryIdentifier(req.ip),
    };
  }

}
