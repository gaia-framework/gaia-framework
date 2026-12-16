import { approvedTrackingContext, trackingControl } from '../../../../tools/registry/TrackingDecision.js';
import type { ConfigService } from '@gaia-framework/config';
import type { PendingRunApproval, RunApprovalJsonValue } from '../../../../../../domain/models/runs/RunApproval.js';
import type { ToolExecutionContext } from '../../../../../../domain/models/tools/ToolExecutionContext.js';
import type { RealtimeToolApprovalDecisionInput } from '../../../../../../domain/ports/speech/RealtimeProvider.js';
import type { ToolInvocationContentItem } from '../../../../../../domain/models/messages/Message.js';
import type { ToolArgumentDisplay } from '../../../../../../domain/models/tools/ToolArgumentDisplay.js';
import type { ToolRegistry } from '../../../../tools/registry/ToolRegistry.js';
import { ToolExecutionFailure, toModelVisibleToolFailure } from '../../../../tools/executors/ToolExecutionFailure.js';
import { resolveToolApprovalPolicy } from '../../../../../services/runs/approval/resolveToolApprovalPolicy.js';
import { NativeRealtimeApprovalStore, createNativePendingApproval } from '../../../base/realtime/NativeRealtimeApprovalStore.js';
import { RealtimeToolInvocationBuilder } from '../../../base/realtime/RealtimeToolInvocationBuilder.js';
import type { FunctionToolCall } from './types.js';

interface GoogleApprovalCheckpoint {
  approvalRequestId: string;
  userId: string;
  connectionId: string;
  call: FunctionToolCall;
  pending: PendingRunApproval;
  context: ToolExecutionContext;
  phase: 'pending' | 'executing';
  finish(result: unknown): void;
  abort: AbortController;
  execute(signal: AbortSignal, approved?: ToolExecutionContext): Promise<unknown>;
}

export class GoogleRealtimeToolApprovals {
  private readonly requests = new NativeRealtimeApprovalStore<GoogleApprovalCheckpoint>();
  private readonly decisions = new Map<string, 'approve' | 'reject'>();
  private readonly byCall = new Map<string, GoogleApprovalCheckpoint>();
  private readonly display: RealtimeToolInvocationBuilder;

  constructor(
    private readonly connectionId: string,
    private readonly ownerId: string,
    private readonly conversationId: string | undefined,
    private readonly config: ConfigService,
    private readonly tools: ToolRegistry,
    private readonly publish: (callId: string, item: ToolInvocationContentItem) => void,
    provider: 'google' | 'vertex' = 'google',
  ) {
    this.display = new RealtimeToolInvocationBuilder(provider, tools);
  }

  run(call: FunctionToolCall, context: ToolExecutionContext, execute: (args: object, signal?: AbortSignal, approved?: ToolExecutionContext) => Promise<unknown>): Promise<unknown> {
    const policy = resolveToolApprovalPolicy(this.config, this.tools, call.name, call.args, context.contextScope);
    if (policy?.mandatory && call.name !== trackingControl) throw this.mandatoryFailure();
    if (!policy || policy.mode === 'allow') return execute(call.args);
    if (policy.mode !== 'always') throw new Error('Unsupported realtime approval policy');

    // Retain exactly what was displayed even if the incoming provider object is reused.
    call = { ...call, args: structuredClone(call.args) };
    const { displayArguments } = this.item(call, 'started');
    const preview = displayArguments ? {
      value: displayArguments.value, redactions: displayArguments.redactions ?? [], collapsed: displayArguments.collapsed ?? [],
    } as ToolArgumentDisplay : undefined;
    const pending = createNativePendingApproval(call.id, call.name, call.args as RunApprovalJsonValue,
      policy.summary?.trim() || `Approve ${call.name}`, policy.approvalCategory, preview);

    return new Promise(resolve => {
      const checkpoint: GoogleApprovalCheckpoint = {
        approvalRequestId: pending.approvalRequestId, connectionId: this.connectionId, userId: context.userId,
        call, pending, context, abort: new AbortController(), phase: 'pending', execute: (signal, approved) => execute(call.args, signal, approved), finish: resolve,
      };
      this.requests.add(checkpoint);
      this.byCall.set(call.id, checkpoint);
      try {
        this.publish(call.id, this.item(call, 'requires_approval', pending));
      } catch (error) {
        this.requests.remove(pending.approvalRequestId);
        this.byCall.delete(call.id);
        throw error;
      }
    });
  }

  async decide(input: RealtimeToolApprovalDecisionInput): Promise<void> {
    if (input.userId !== this.ownerId) throw new Error('Realtime approval request not found');
    if (input.source !== 'ui' || (input.conversationId != null && input.conversationId !== this.conversationId)) {
      throw new Error('An authenticated decision for this call is required.');
    }

    const prior = this.decisions.get(input.approvalRequestId);
    if (prior && prior !== input.decision) throw new Error('This approval already has a different decision.');

    await this.requests.resolve(this.connectionId, input, async checkpoint => {
      const { call } = checkpoint;
      if (this.byCall.get(call.id) !== checkpoint || checkpoint.phase !== 'pending') throw new Error('This action is no longer pending.');
      this.decisions.set(input.approvalRequestId, input.decision);
      if (input.decision === 'reject') {
        const output = { status: 'rejected', message: 'The caller declined this action. It did not run.' };
        this.finish(checkpoint, 'rejected', output);
        return { functionName: call.name, status: 'rejected', output: undefined };
      }
      if (input.decision !== 'approve') throw new Error('Unsupported approval decision');

      checkpoint.phase = 'executing';
      try {
        this.publish(call.id, this.item(call, 'executing'));
        const current = resolveToolApprovalPolicy(this.config, this.tools, call.name, call.args, checkpoint.context.contextScope);
        if (current?.mandatory && call.name !== trackingControl) throw this.mandatoryFailure();
        if (current && current.mode !== 'always' && current.mode !== 'allow') throw new Error('Unsupported realtime approval policy');

        checkpoint.abort.signal.throwIfAborted();
        const signal = checkpoint.abort.signal;
        const approved = call.name === trackingControl
          ? approvedTrackingContext({ ...checkpoint.context, abortSignal: signal }, checkpoint.pending, input)
          : undefined;
        const result = await checkpoint.execute(signal, approved);
        this.finish(checkpoint, 'completed', result);
        return { functionName: call.name, status: 'completed', output: undefined };
      } catch (error) {
        const output = error instanceof ToolExecutionFailure
          ? toModelVisibleToolFailure(error) : { error: 'Tool execution failed or was not authorized.' };
        this.finish(checkpoint, 'failed', output);
        return { functionName: call.name, status: 'failed', output: undefined };
      }
    });
  }

  cancel(callId: string): void {
    const checkpoint = this.byCall.get(callId);
    if (!checkpoint) return;

    this.requests.remove(checkpoint.approvalRequestId);
    checkpoint.abort.abort();
    const started = checkpoint.phase === 'executing';
    this.finish(checkpoint, started ? 'failed' : 'cancelled', {
      status: started ? 'outcome_unknown' : 'cancelled',
      message: started ? 'The call ended while the action was executing. Check its result before retrying.' : 'The action was cancelled before execution.',
    });
  }

  close(): void {
    for (const id of this.byCall.keys()) this.cancel(id);
    this.requests.clearConnection(this.connectionId);
    this.decisions.clear();
  }

  private finish(checkpoint: GoogleApprovalCheckpoint, status: ToolInvocationContentItem['status'], result: unknown): void {
    if (this.byCall.get(checkpoint.call.id) !== checkpoint) return;

    this.byCall.delete(checkpoint.call.id);
    try {
      this.publish(checkpoint.call.id, this.item(checkpoint.call, status, undefined, result));
    } finally {
      checkpoint.finish(result);
    }
  }

  private item(call: FunctionToolCall, status: ToolInvocationContentItem['status'], pendingApproval?: PendingRunApproval, rawResult?: unknown) {
    return this.display.buildRealtimeToolInvocationContentItem({
      responseId: this.connectionId, providerToolCallId: call.id, functionName: call.name,
      rawArguments: call.args, pendingApproval, rawResult, status,
    });
  }

  private mandatoryFailure(): ToolExecutionFailure {
    return new ToolExecutionFailure('tool_approval_required', false, 'not_executed', 'This action requires a GAIA Run with approval of its exact contents.');
  }
}
