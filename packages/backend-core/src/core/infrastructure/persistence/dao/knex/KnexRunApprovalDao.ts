import { recordTelemetry } from '../../../../domain/ports/metrics/recordTelemetry.js';
import type { MetricsService } from '../../../../domain/ports/metrics/MetricsService.js';
import { assertRunExecutionFence, assertRunLeaseOwnership } from './RunExecutionFence.js';
import { RunExecutionLeaseLostError } from '../../../../domain/errors/RunExecutionLeaseLostError.js';
import { RunRecoveryRequiredError } from '../../../../domain/errors/RunRecoveryRequiredError.js';
import type { RunExecutionAuthority } from '../../../../domain/models/runs/RunExecutionSettings.js';
import { inject, injectable, optional } from "inversify";
import { SharedTypes } from '../../../../../shared/di/types.js';
import { WorkspaceToolPreparationPending, type WorkspaceToolClaimGate } from '../../../../../shared/infrastructure/persistence/WorkspaceToolClaimGate.js';
import { isDeepStrictEqual } from "node:util";
import type { Knex } from "knex";
import { VOICE_ADMISSION_PROVIDER, RunApprovalCheckpoint, RunApprovalCheckpointToolCalls, RunApprovalJsonValue, RunApprovalRequest, RunToolCallCheckpoint, RunToolCallExecutionResult } from "../../../../domain/models/runs/RunApproval.js";
import { cancelUnclaimedToolCall } from '../../../../domain/models/runs/RunToolCallCancellation.js';
import { assertVoiceChildApprovalAuthority } from './RunApprovalVoiceChildAuthority.js';
import { RunApprovalDao } from "../RunApprovalDao.js";
import { approvalDecisionEvent, type RunApprovalDecision } from '../../../../domain/models/runs/RunApproval.js';
import { KnexRunEventSequenceGenerator } from '../../../events/run-events/KnexRunEventSequenceGenerator.js';
import { insertRunEvent } from './KnexRunEventDao.js';
import CoreTypes from "../../../di/types.js";
import { assertNoResolvedMediaForPersistence } from "../../../../domain/services/media/DurableMediaGuard.js";
import type { MediaReferenceRecorder } from "../../repositories/media/KnexMediaReferenceRecorder.js";
import { readSubagentCompletion, SUBAGENT_COMPLETION_PROVIDER } from '../../../../domain/services/runs/SubagentJoinContinuation.js';
import {
  RUN_TOOL_RESULT_CALL_SCAN_LIMIT, RUN_TOOL_RESULT_CHECKPOINT_SCAN_LIMIT,
  type RunToolResultCheckpointPage, type RunToolResultListPosition,
} from '../../../../domain/models/runs/RunToolResultDiscovery.js';

type MarkRequestDecidedParams = Parameters<RunApprovalDao["markRequestDecided"]>[0];

interface ApprovalRequestRow extends Omit<RunApprovalRequest, "metadata" | "gatedToolCalls"> {
  gatedToolCalls: string | RunApprovalRequest["gatedToolCalls"];
  metadata?: string | Record<string, RunApprovalJsonValue> | null;
}

interface ApprovalCheckpointRow extends Omit<RunApprovalCheckpoint, "continuationDelta" | "toolCalls"> {
  continuationDelta: string | RunApprovalJsonValue[];
  toolCalls: string | RunApprovalCheckpoint["toolCalls"];
}

@injectable()
export class KnexRunApprovalDao implements RunApprovalDao {
  async getLatestCheckpointForRun(runId: string): Promise<RunApprovalCheckpoint | null> {
    const row = await this.knexClient('run_approval_checkpoints').where({ runId }).orderBy('createdAt', 'desc').first();
    return row ? this.mapCheckpoint(row as ApprovalCheckpointRow) : null;
  }
  async suspendCheckpointForVoiceContext(checkpointId: string, authority?: RunExecutionAuthority): Promise<RunApprovalCheckpoint> {
    return await this.knexClient.transaction(async trx => {
      await this.fenceCheckpoint(trx, checkpointId, authority);
      // Update only the wait status: an approval decision or sibling result may have just been saved.
      const changed = await trx('run_approval_checkpoints').where({ id: checkpointId })
        .whereNot({ status: 'consumed' }).update({ status: 'context_wait', updatedAt: new Date() });

      if (!changed)
        throw new Error('Continuation is unavailable');

      return this.mapCheckpoint(await trx('run_approval_checkpoints').where({ id: checkpointId }).first());
    });
  }

  async createExecutionCheckpoint(checkpoint: RunApprovalCheckpoint, authority: RunExecutionAuthority, mediaReferences?: unknown): Promise<void> {
    if (!['execution', 'subagent'].includes(checkpoint.kind ?? '') || !checkpoint.durableExecution || checkpoint.approvalRequestId
      || checkpoint.toolCalls.some(call => call.approvalRequired)) {
      throw new RunRecoveryRequiredError();
    }

    assertNoResolvedMediaForPersistence(checkpoint);

    await this.knexClient.transaction(async trx => {
      await this.advanceDurableCheckpoint(trx, checkpoint, authority);
      await trx('run_approval_checkpoints').insert({
        ...checkpoint, continuationDelta: JSON.stringify(checkpoint.continuationDelta), toolCalls: JSON.stringify(checkpoint.toolCalls),
      });
      await this.recordCheckpointMedia(trx, checkpoint, mediaReferences);
    });
  }

  private async advanceDurableCheckpoint(trx: Knex.Transaction, checkpoint: RunApprovalCheckpoint, authority?: RunExecutionAuthority): Promise<void> {
    if (!checkpoint.durableExecution) return;

    const callIds = checkpoint.toolCalls.map(call => call.providerCallId);

    if (!authority || authority.runId !== checkpoint.runId || checkpoint.baseMessageCount !== 0
      || !Number.isSafeInteger(checkpoint.consumedRounds) || checkpoint.consumedRounds! < 1
      || !callIds.length || callIds.some(id => typeof id !== 'string' || !id.trim()) || new Set(callIds).size !== callIds.length
      || checkpoint.toolCalls.some(call => call.executionStatus !== 'pending')) {
      throw new RunRecoveryRequiredError();
    }

    await assertRunExecutionFence(trx, authority);
    const latest = await trx('run_approval_checkpoints').where({ runId: checkpoint.runId, durableExecution: true })
      .max('consumedRounds as rounds').first();

    if (checkpoint.consumedRounds! <= Number(latest?.rounds ?? 0)) {
      throw new RunRecoveryRequiredError();
    }

    const rows = await trx('run_approval_checkpoints').where({ runId: checkpoint.runId }).whereNot({ status: 'consumed' });

    for (const row of rows) {
      const previous = this.mapCheckpoint(row);

      if (!previous.durableExecution || previous.toolCalls.some(call => !this.isTerminalExecutionStatus(call.executionStatus))) {
        throw new RunRecoveryRequiredError();
      }

      // Preserve the original provider input and results as execution history.
      await trx('run_approval_checkpoints').where({ id: previous.id }).update({ status: 'consumed', consumedAt: new Date() });
    }
  }

  private async fenceCheckpoint(trx: Knex.Transaction, checkpointId: string, authority?: RunExecutionAuthority): Promise<void> {
    const row = await trx('run_approval_checkpoints').where({ id: checkpointId }).first();

    if (!row) return;
    if (!row.durableExecution && !authority) return;

    if (!authority || authority.runId !== row.runId) throw new RunRecoveryRequiredError();

    await assertRunExecutionFence(trx, authority);
  }

  async createVoiceContextCheckpoint(checkpoint: RunApprovalCheckpoint, authority?: RunExecutionAuthority): Promise<void> {
    const completionJoin = checkpoint.kind === 'subagent_join' && checkpoint.provider === SUBAGENT_COMPLETION_PROVIDER
      && checkpoint.status === 'context_wait' && checkpoint.toolCalls.length === 0;
    if (completionJoin)
      readSubagentCompletion(checkpoint.continuationDelta);

    if ((!completionJoin && !['voice_context', 'subagent'].includes(checkpoint.kind ?? '')) || checkpoint.approvalRequestId !== null
      || checkpoint.toolCalls.some(call => call.approvalRequired))
      throw new Error('Invalid voice continuation');

    assertNoResolvedMediaForPersistence(checkpoint);

    await this.knexClient.transaction(async trx => {
      if (authority || checkpoint.durableExecution) {
        if (authority?.runId !== checkpoint.runId) throw new RunRecoveryRequiredError();
        await assertRunExecutionFence(trx, authority);
      }
      await trx('run_approval_checkpoints').insert({
        ...checkpoint,
        continuationDelta: JSON.stringify(checkpoint.continuationDelta),
        toolCalls: JSON.stringify(checkpoint.toolCalls)
      });
      await this.mediaReferenceRecorder.replaceReferences(trx, 'run_approval', checkpoint.id, checkpoint);
    });
  }

  async deferCheckpointToolCalls(checkpointId: string, providerCallIds: string[], authority?: RunExecutionAuthority): Promise<void> {
    await this.knexClient.transaction(async trx => {
      await this.fenceCheckpoint(trx, checkpointId, authority);
      let query = trx('run_approval_checkpoints').where({ id: checkpointId });

      if (!String(trx.client.config.client).includes('sqlite'))
        query = query.forUpdate();

      const row = await query.first();

      if (!row || row.status === 'consumed')
        throw new Error('Continuation is unavailable');

      const checkpoint = this.mapCheckpoint(row as ApprovalCheckpointRow);

      // Typed pre-admission suspension and idempotent coordination recovery may defer calls. External claims never reset.
      if (await trx('voice_tool_operations').where({ runId: checkpoint.runId })
        .whereIn('providerCallId', providerCallIds).first('id'))
        throw new Error('An admitted operation cannot be deferred');

      const ids = new Set(providerCallIds);
      const toolCalls = checkpoint.toolCalls.map(call => ids.has(call.providerCallId)
        && call.executionStatus === 'executing'
        ? { ...call, executionStatus: 'pending' as const } : call);

      await trx('run_approval_checkpoints').where({ id: checkpointId }).update({ toolCalls: JSON.stringify(toolCalls), updatedAt: new Date() });
    });
  }

  private readonly knexClient: Knex;

  constructor(
    @inject(CoreTypes.KnexClient) knexClient: Knex,
    @inject(CoreTypes.MediaReferenceRecorder)
    private readonly mediaReferenceRecorder: MediaReferenceRecorder,
    @optional() @inject(SharedTypes.WorkspaceToolClaimGate) private readonly workspaceGate?: WorkspaceToolClaimGate,
    @optional() @inject(CoreTypes.MetricsService) private readonly metrics?: MetricsService,
  ) {
    this.knexClient = knexClient;
  }

  async createApprovalWithCheckpoint(params: {
    request: RunApprovalRequest;
    checkpoint: RunApprovalCheckpoint;
    authority?: RunExecutionAuthority;
    mediaReferences?: unknown;
  }): Promise<void> {
    assertNoResolvedMediaForPersistence(params);

    await this.knexClient.transaction(async (trx) => {
      await this.advanceDurableCheckpoint(trx, params.checkpoint, params.authority);
      await trx("run_approval_checkpoints").insert({
        ...params.checkpoint,
        continuationDelta: JSON.stringify(params.checkpoint.continuationDelta),
        toolCalls: JSON.stringify(params.checkpoint.toolCalls),
      });

      await trx("run_approval_requests").insert({
        ...params.request,
        gatedToolCalls: JSON.stringify(params.request.gatedToolCalls),
        metadata: params.request.metadata ? JSON.stringify(params.request.metadata) : null,
      });
      await this.recordCheckpointMedia(trx, params.checkpoint, params.mediaReferences);
      await this.mediaReferenceRecorder.replaceReferences(
        trx,
        'run_approval',
        params.request.id,
        params.request,
      );
    });
    recordTelemetry(() => {
      this.metrics?.incrementCounter('run_approval_requests_total');
      this.metrics?.incrementCounter('run_gated_tool_calls_total', params.request.gatedToolCalls.length);
    });
  }

  async getRequestById(approvalRequestId: string): Promise<RunApprovalRequest | null> {
    const row = await this.knexClient("run_approval_requests")
      .where({ id: approvalRequestId })
      .first();

    return row ? this.mapRequest(row as ApprovalRequestRow) : null;
  }

  async getCheckpointById(checkpointId: string): Promise<RunApprovalCheckpoint | null> {
    const row = await this.knexClient("run_approval_checkpoints")
      .where({ id: checkpointId })
      .first();

    return row ? this.mapCheckpoint(row as ApprovalCheckpointRow) : null;
  }

  async getPendingRequestForRun(runId: string): Promise<RunApprovalRequest | null> {
    const row = await this.knexClient("run_approval_requests")
      .where({ runId, status: "pending" })
      .orderBy("createdAt", "desc")
      .first();

    return row ? this.mapRequest(row as ApprovalRequestRow) : null;
  }

  async getActiveCheckpointForRun(runId: string): Promise<RunApprovalCheckpoint | null> {
    const row = await this.knexClient("run_approval_checkpoints")
      .where({ runId })
      .whereIn("status", ["waiting", "approved", "rejected", "executing", "context_wait"])
      .orderBy("createdAt", "desc")
      .first();

    return row ? this.mapCheckpoint(row as ApprovalCheckpointRow) : null;
  }

  async getRejectedToolNames(runId: string): Promise<ReadonlySet<string>> {
    const rows = await this.knexClient("run_approval_requests")
      .where({ runId, status: "rejected" })
      .select("gatedToolCalls");

    return new Set(rows.flatMap(row => {
      const calls = this.parseJson(row.gatedToolCalls) as RunApprovalRequest["gatedToolCalls"];
      return calls.map(call => call.toolName);
    }));
  }

  async getToolCallCheckpointsForRun(runId: string): Promise<RunApprovalCheckpointToolCalls[]> {
    const rows = await this.knexClient("run_approval_checkpoints")
      .select("id", "runId", "provider", "toolCalls")
      .where({ runId })
      .orderBy("createdAt")
      .orderBy("id");

    return rows.map(row => ({
      id: row.id,
      runId: row.runId,
      provider: row.provider,
      toolCalls: this.parseJson(row.toolCalls) as RunToolCallCheckpoint[],
    }));
  }

  async listOwnedToolResultCheckpoints(
    runId: string, userId: string, position?: RunToolResultListPosition,
  ): Promise<RunToolResultCheckpointPage | null> {
    if (position && this.knexClient.client.config.client === 'pg'
      && [position.checkpointId, position.throughCheckpointId].some(id => !/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(id))) {
      return null;
    }

    const owned = this.knexClient('run_approval_checkpoints as checkpoint')
      .join('runs as run', 'run.id', 'checkpoint.runId')
      .where('run.id', runId).where('run.userId', userId).where('checkpoint.durableExecution', true);
    const watermarkQuery = owned.clone();

    if (position) watermarkQuery.where('checkpoint.id', position.throughCheckpointId);

    const watermark = await watermarkQuery.orderBy('checkpoint.createdAt', 'desc').orderBy('checkpoint.id', 'desc').first('checkpoint.id');

    if (!watermark) return position ? null : { throughCheckpointId: null, checkpoints: [] };

    const query = owned.clone();
    this.boundToolResultCheckpoints(query, runId, watermark.id, 'before');

    if (position) this.boundToolResultCheckpoints(query, runId, position.checkpointId, 'after');

    // Only tool metadata is returned to the service. Never load the private continuation.
    // Tool calls share one JSON column; bound checkpoint rows and each projected call slice.
    const rows = await query.select('checkpoint.id', 'checkpoint.toolCalls')
      .orderBy('checkpoint.createdAt').orderBy('checkpoint.id').limit(RUN_TOOL_RESULT_CHECKPOINT_SCAN_LIMIT + 1);

    return {
      throughCheckpointId: watermark.id,
      checkpoints: rows.map(row => this.toolResultCheckpoint(row, position)),
    };
  }

  private boundToolResultCheckpoints(query: Knex.QueryBuilder, runId: string, checkpointId: string, direction: 'before' | 'after') {
    // Compare stored timestamps directly, preserving database precision in cursor boundaries.
    const timestamp = this.knexClient('run_approval_checkpoints').select('createdAt')
      .where({ runId, id: checkpointId, durableExecution: true });

    query.where(function () {
      this.where('checkpoint.createdAt', direction === 'before' ? '<' : '>', timestamp.clone())
        .orWhere(function () {
          this.where('checkpoint.createdAt', '=', timestamp.clone())
            .where('checkpoint.id', direction === 'before' ? '<=' : '>=', checkpointId);
        });
    });
  }

  private toolResultCheckpoint(
    row: { id: string; toolCalls: unknown }, position?: RunToolResultListPosition,
  ): RunToolResultCheckpointPage['checkpoints'][number] {
    const parsed = this.parseJson(row.toolCalls);
    const calls = Array.isArray(parsed) ? parsed as RunToolCallCheckpoint[] : [];
    const callOffset = position?.checkpointId === row.id ? position.callOffset : 0;

    return {
      checkpointId: row.id, callOffset, callCount: calls.length,
      calls: calls.slice(callOffset, callOffset + RUN_TOOL_RESULT_CALL_SCAN_LIMIT).map(call => ({
        providerCallId: call.providerCallId, toolName: call.toolName, executionStatus: call.executionStatus,
      })),
    };
  }

  async findRequestForApprovalBatch(params: {
    runId: string;
    approvalBatchHash: string;
  }): Promise<RunApprovalRequest | null> {
    const row = await this.knexClient("run_approval_requests")
      .where(params)
      .first();

    return row ? this.mapRequest(row as ApprovalRequestRow) : null;
  }

  async markRequestDecided(params: MarkRequestDecidedParams): Promise<RunApprovalDecision | null> {
    return this.knexClient.transaction(async (trx) => {
      // Cancellation writes the parent Run first. Lock it before requests/checkpoints,
      // so consent cannot be recorded after cancellation has already committed.
      if (!await this.lockRunForDecision(trx, params.approvalRequestId)) {
        if (params.voiceChildAuthority) throw new Error('Voice child approval authority changed');

        return null;
      }

      let requestQuery = trx("run_approval_requests")
        .where({ id: params.approvalRequestId })
        .first();

      if (typeof requestQuery.forUpdate === "function") {
        requestQuery = requestQuery.forUpdate();
      }

      const requestRow = await requestQuery;

      if (!requestRow) {
        return null;
      }

      const request = this.mapRequest(requestRow as ApprovalRequestRow);

      if (request.status !== "pending") {
        return null;
      }

      let checkpointQuery = trx("run_approval_checkpoints")
        .where({ id: request.checkpointId })
        .first();

      if (typeof checkpointQuery.forUpdate === "function") {
        checkpointQuery = checkpointQuery.forUpdate();
      }

      const checkpointRow = await checkpointQuery;

      const checkpoint = checkpointRow ? this.mapCheckpoint(checkpointRow as ApprovalCheckpointRow) : null;

      if (!checkpoint || checkpoint.status === "consumed")
        return null;

      if (params.voiceChildAuthority)
        await assertVoiceChildApprovalAuthority(trx, params.decidedByUserId, params.voiceChildAuthority, request, checkpoint, params.status);

      const toolCalls = checkpoint?.toolCalls.map((toolCall) => ({
        ...toolCall,
        approvalStatus: toolCall.approvalRequired ? params.status : toolCall.approvalStatus,
      }));

      const [decidedRow] = await trx("run_approval_requests")
        .where({ id: params.approvalRequestId, status: "pending" })
        .update({
          status: params.status,
          decidedAt: params.decidedAt,
          decidedByUserId: params.decidedByUserId,
          metadata: JSON.stringify({
            ...(request.metadata ?? {}),
            ...(params.decisionAudit ? { decisionAudit: params.decisionAudit } : {}),
            ...(params.voiceChildAuthority ? { voiceChildDispatchReady: false } : {}),
          }),
        }).returning('*');

      if (!decidedRow) {
        return null;
      }

      await trx("run_approval_checkpoints")
        .where({ id: request.checkpointId })
        .update({
          status: params.status,
          ...(toolCalls ? { toolCalls: JSON.stringify(toolCalls) } : {}),
          updatedAt: params.decidedAt,
        });

      const decided = this.mapRequest(decidedRow as ApprovalRequestRow);
      if (!params.decisionEventId) return decided;

      // A restart between consent and dispatch must preserve the decision in
      // replay. Roll back both the decision and its sequence if storage fails.
      const sequence = await new KnexRunEventSequenceGenerator(trx, this.metrics).next(decided.runId);
      const decisionEvent = approvalDecisionEvent(decided, params.status, params.decisionEventId, sequence);
      assertNoResolvedMediaForPersistence(decisionEvent.payload);
      await insertRunEvent(trx, decisionEvent, this.mediaReferenceRecorder);
      return { ...decided, decisionEvent };
    });
  }

  private async lockRunForDecision(trx: Knex.Transaction, approvalRequestId: string): Promise<boolean> {
    let query = trx('runs').whereIn('id', trx('run_approval_requests')
      .select('runId').where({ id: approvalRequestId }));

    if (!String(trx.client.config.client).includes('sqlite')) query = query.forUpdate();

    const run = await query.first('status', 'cancelRequestedAt');

    return !!run && ['queued', 'running'].includes(run.status) && run.cancelRequestedAt == null;
  }

  async assertVoiceChildApprovalAuthority(params: Parameters<RunApprovalDao['assertVoiceChildApprovalAuthority']>[0]): Promise<void> {
    await this.knexClient.transaction(async trx => {
      let requestQuery = trx('run_approval_requests').where({ id: params.approvalRequestId });

      if (typeof requestQuery.forUpdate === 'function') requestQuery = requestQuery.forUpdate();

      const requestRow = await requestQuery.first();

      if (!requestRow || requestRow.runId !== params.runId || requestRow.status !== params.status)
        throw new Error('Voice child approval authority changed');

      const request = this.mapRequest(requestRow as ApprovalRequestRow);
      let checkpointQuery = trx('run_approval_checkpoints').where({ id: request.checkpointId });

      if (typeof checkpointQuery.forUpdate === 'function') checkpointQuery = checkpointQuery.forUpdate();

      const checkpointRow = await checkpointQuery.first();

      if (!checkpointRow) throw new Error('Voice child approval authority changed');

      await assertVoiceChildApprovalAuthority(trx, params.userId, params.authority, request,
        this.mapCheckpoint(checkpointRow as ApprovalCheckpointRow), params.status);
      // Recovery may deliver this decision only after the final authority
      // check commits. Never persist the voice authority itself.
      await trx('run_approval_requests').where({ id: request.id }).update({
        metadata: JSON.stringify({ ...request.metadata, voiceChildDispatchReady: true }),
      });
    });
  }

  async updateCheckpoint(checkpoint: RunApprovalCheckpoint, authority?: RunExecutionAuthority): Promise<RunApprovalCheckpoint> {
    assertNoResolvedMediaForPersistence(checkpoint);

    await this.knexClient.transaction(async trx => {
      await this.fenceCheckpoint(trx, checkpoint.id, authority);
      await trx("run_approval_checkpoints").where({ id: checkpoint.id }).update({
        ...checkpoint,
        continuationDelta: JSON.stringify(checkpoint.continuationDelta),
        toolCalls: JSON.stringify(checkpoint.toolCalls),
      });
      await this.recordCheckpointMedia(trx, checkpoint);
    });

    return checkpoint;
  }

  async markCheckpointExecuting(checkpointId: string, authority?: RunExecutionAuthority): Promise<RunApprovalCheckpoint | null> {
    return await this.knexClient.transaction(async (trx) => {
      await this.fenceCheckpoint(trx, checkpointId, authority);
      const updatedAt = new Date();
      const existing = await trx('run_approval_checkpoints').where({ id: checkpointId }).first();
      const eligible = ['approved', 'rejected', 'context_wait'];

      if (['voice_context', 'subagent', 'subagent_join'].includes(existing?.kind) || existing?.durableExecution)
        eligible.push('executing');

      const [row] = await trx("run_approval_checkpoints")
        .where({ id: checkpointId })
        .whereIn('status', eligible)
        .update({ status: "executing", updatedAt })
        .returning('*');

      return row ? this.mapCheckpoint(row as ApprovalCheckpointRow) : null;
    });
  }

  async markCheckpointConsumedAndClearContinuation(checkpointId: string, authority?: RunExecutionAuthority, retainContinuation?: boolean): Promise<RunApprovalCheckpoint | null> {
    return await this.knexClient.transaction(async (trx) => {
      await this.fenceCheckpoint(trx, checkpointId, authority);
      const current = await trx('run_approval_checkpoints').where({ id: checkpointId }).first();

      if (current?.durableExecution) {
        const checkpoint = this.mapCheckpoint(current);

        if (checkpoint.toolCalls.some(call => !this.isTerminalExecutionStatus(call.executionStatus))) {
          throw new RunRecoveryRequiredError();
        }

        // A pre-provider voice pause has no tool or provider state to resume. Its Run
        // snapshot already exists. Retire this marker before validating the first binding.
        if (checkpoint.kind !== 'voice_context' || checkpoint.provider !== VOICE_ADMISSION_PROVIDER)
          return checkpoint; // Keep real execution boundaries until their successor is saved atomically.

        if (checkpoint.approvalRequestId || checkpoint.toolCalls.length || checkpoint.continuationDelta.length || checkpoint.consumedRounds)
          throw new RunRecoveryRequiredError();
      }

      const consumedAt = new Date();
      const updatedCount = await trx("run_approval_checkpoints")
        .where({ id: checkpointId, status: "executing" })
        .update({
          status: "consumed",
          ...(retainContinuation ? {} : { continuationDelta: JSON.stringify([]) }),
          consumedAt,
          updatedAt: consumedAt,
        });

      if (updatedCount === 0)
        return null;

      const row = await trx("run_approval_checkpoints").where({ id: checkpointId }).first();

      if (!row)
        return null;

      const checkpoint = this.mapCheckpoint(row as ApprovalCheckpointRow);

      await this.mediaReferenceRecorder.replaceReferences(trx, "run_approval", checkpointId, checkpoint);

      return checkpoint;
    });
  }

  async cancelActiveCheckpointAndClearContinuation(runId: string, authority?: RunExecutionAuthority): Promise<void> {
    const expired = await this.knexClient.transaction<number>(async (trx) => {
      if (authority) {
        if (authority.runId !== runId) throw new RunExecutionLeaseLostError();

        await assertRunLeaseOwnership(trx, authority);
      }

      // Approval decisions lock requests before checkpoints; keep that order here.
      let requestQuery = trx("run_approval_requests").where({ runId, status: "pending" })
        .orderBy("id");

      if (typeof requestQuery.forUpdate === "function")
        requestQuery = requestQuery.forUpdate();

      await requestQuery.select("id");

      // Serialize cancellation against execution claims on the same checkpoint rows.
      let query = trx("run_approval_checkpoints").where({ runId })
        .whereNot({ status: "consumed" }).orderBy("id");

      if (typeof query.forUpdate === "function")
        query = query.forUpdate();

      const rows = await query.select();
      const consumedAt = new Date();
      for (const row of rows) {
        const checkpoint = this.mapCheckpoint(row as ApprovalCheckpointRow);

        checkpoint.toolCalls = checkpoint.toolCalls.map(cancelUnclaimedToolCall);
        checkpoint.status = "consumed";
        if (!checkpoint.durableExecution) checkpoint.continuationDelta = [];
        checkpoint.consumedAt = consumedAt;
        checkpoint.updatedAt = consumedAt;
        await trx("run_approval_checkpoints").where({ id: checkpoint.id }).update({
          status: checkpoint.status, toolCalls: JSON.stringify(checkpoint.toolCalls),
          continuationDelta: JSON.stringify(checkpoint.continuationDelta), consumedAt, updatedAt: consumedAt,
        });
        await this.recordCheckpointMedia(trx, checkpoint);
      }

      const count = await trx("run_approval_requests").where({ runId, status: "pending" })
        .update({ status: "expired", decidedAt: consumedAt });

      return Number(count);
    });

    if (expired) recordTelemetry(() => this.metrics?.incrementCounter('run_approval_expirations_total', expired));
  }

  async claimCheckpointToolCallsForExecution(
    checkpointId: string,
    providerCallIds: string[], authority?: RunExecutionAuthority
  ): Promise<RunToolCallCheckpoint[]> {
    if (providerCallIds.length === 0) {
      return [];
    }

    const result = await this.knexClient.transaction(async (trx) => {
      await this.fenceCheckpoint(trx, checkpointId, authority);
      let query = trx("run_approval_checkpoints").where({ id: checkpointId });

      if (typeof query.forUpdate === "function") {
        query = query.forUpdate();
      }

      const row = await query.first();

      if (!row) {
        throw new Error("Approval checkpoint not found");
      }

      const checkpoint = this.mapCheckpoint(row as ApprovalCheckpointRow);

      if (checkpoint.status === "consumed") {
        throw new Error("Approval checkpoint has already been consumed");
      }

      if (checkpoint.durableExecution && checkpoint.toolCalls.some(call => providerCallIds.includes(call.providerCallId)
        && call.approvalRequired && call.approvalStatus !== 'approved')) {
        throw new RunRecoveryRequiredError();
      }

      const requestedCallIds = new Set(providerCallIds);
      if (checkpoint.durableExecution && this.workspaceGate) {
        const pending = checkpoint.toolCalls.filter(call => requestedCallIds.has(call.providerCallId) && call.executionStatus === 'pending');
        if (await this.workspaceGate.defer(trx, checkpoint.runId, pending.map(call => call.toolName))) return null;
      }
      const claimedCalls: RunToolCallCheckpoint[] = [];
      const updatedAt = new Date();
      const toolCalls = checkpoint.toolCalls.map((toolCall) => {
        if (!requestedCallIds.has(toolCall.providerCallId) || toolCall.executionStatus !== "pending") {
          return toolCall;
        }

        const claimedCall: RunToolCallCheckpoint = {
          ...toolCall,
          executionStatus: "executing",
        };
        claimedCalls.push(claimedCall);

        return claimedCall;
      });

      if (claimedCalls.length > 0) {
        await trx("run_approval_checkpoints")
          .where({ id: checkpointId })
          .update({
            toolCalls: JSON.stringify(toolCalls),
            updatedAt,
          });
      }

      return claimedCalls;
    });
    // The original call stays pending. Preparation must commit before another worker can act on it.
    if (result === null) throw new WorkspaceToolPreparationPending();
    return result;
  }

  async recordCheckpointToolCallResults(
    checkpointId: string,
    results: RunToolCallExecutionResult[], authority?: RunExecutionAuthority
  ): Promise<RunApprovalCheckpoint> {
    assertNoResolvedMediaForPersistence(results);

    return this.knexClient.transaction(async (trx) => {
      await this.fenceCheckpoint(trx, checkpointId, authority);
      let query = trx("run_approval_checkpoints").where({ id: checkpointId });

      if (typeof query.forUpdate === "function") {
        query = query.forUpdate();
      }

      const row = await query.first();

      if (!row) {
        throw new Error("Approval checkpoint not found");
      }

      const checkpoint = this.mapCheckpoint(row as ApprovalCheckpointRow);

      if (checkpoint.status === "consumed") {
        throw new Error("Approval checkpoint has already been consumed");
      }

      const resultsByCallId = new Map(results.map((result) => [result.providerCallId, result]));
      const updatedAt = new Date();
      const updatedCheckpoint: RunApprovalCheckpoint = {
        ...checkpoint,
        updatedAt,
        toolCalls: checkpoint.toolCalls.map((toolCall) => {
          const result = resultsByCallId.get(toolCall.providerCallId);

          if (!result) {
            return toolCall;
          }

          if (this.isTerminalExecutionStatus(toolCall.executionStatus)) {
            const sameStatus = toolCall.executionStatus === result.executionStatus;
            const sameOutput = samePersistedJson(toolCall.output, result.output);
            const sameError = samePersistedJson(toolCall.error, result.error);

            if (!sameStatus || !sameOutput || !sameError) {
              throw new Error(`Approval checkpoint tool call ${result.providerCallId} already has terminal output`);
            }

            return toolCall;
          }

          return {
            ...toolCall,
            executionStatus: result.executionStatus,
            output: result.output,
            error: result.error,
          };
        }),
      };

      await trx("run_approval_checkpoints")
        .where({ id: checkpointId })
        .update({
          toolCalls: JSON.stringify(updatedCheckpoint.toolCalls),
          updatedAt,
        });
      await this.recordCheckpointMedia(trx, updatedCheckpoint);

      return updatedCheckpoint;
    });
  }

  private isTerminalExecutionStatus(status: string): boolean {
    return status === "succeeded" || status === "failed" || status === "skipped";
  }

  private async recordCheckpointMedia(trx: Knex.Transaction, checkpoint: RunApprovalCheckpoint, references?: unknown): Promise<void> {
    if (checkpoint.durableExecution) {
      // Original encrypted input remains execution history; later result writes must
      // not remove its media references simply because ciphertext hides those IDs.
      await this.mediaReferenceRecorder.addReferences(trx, 'run_approval', checkpoint.id, [checkpoint, references]);
    } else {
      await this.mediaReferenceRecorder.replaceReferences(trx, 'run_approval', checkpoint.id, checkpoint);
    }
  }

  private mapRequest(row: ApprovalRequestRow): RunApprovalRequest {
    return {
      ...row,
      gatedToolCalls: this.parseJson(row.gatedToolCalls) as RunApprovalRequest["gatedToolCalls"],
      metadata: this.parseJson(row.metadata) as Record<string, RunApprovalJsonValue> | null,
      createdAt: new Date(row.createdAt),
      decidedAt: row.decidedAt ? new Date(row.decidedAt) : null,
    };
  }

  private mapCheckpoint(row: ApprovalCheckpointRow): RunApprovalCheckpoint {
    return {
      ...row,
      durableExecution: Boolean(row.durableExecution),
      continuationDelta: this.parseJson(row.continuationDelta) as RunApprovalJsonValue[],
      toolCalls: this.parseJson(row.toolCalls) as RunApprovalCheckpoint["toolCalls"],
      createdAt: new Date(row.createdAt),
      updatedAt: new Date(row.updatedAt),
      consumedAt: row.consumedAt ? new Date(row.consumedAt) : null,
    };
  }

  private parseJson(value: unknown): unknown {
    if (typeof value !== "string") {
      return value ?? null;
    }

    try {
      return JSON.parse(value);
    } catch {
      return null;
    }
  }
}

function samePersistedJson(left: RunApprovalJsonValue | undefined, right: RunApprovalJsonValue | undefined): boolean {
  // JSONB object key order is not stable; compare values after persistence normalization.
  return isDeepStrictEqual(JSON.parse(JSON.stringify(left ?? null)), JSON.parse(JSON.stringify(right ?? null)));
}
