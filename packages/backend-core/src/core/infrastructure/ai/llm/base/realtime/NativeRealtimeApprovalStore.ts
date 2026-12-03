import { createHash, randomUUID } from 'node:crypto';
import { compareOrdinalStrings } from '@gaia-framework/workspace-machine-protocol/ordinal';
import type { PendingRunApproval, RunApprovalJsonValue } from '../../../../../domain/models/runs/RunApproval.js';
import type { ToolArgumentDisplay } from '../../../../../domain/models/tools/ToolArgumentDisplay.js';
import type { RealtimeToolApprovalDecisionInput } from '../../../../../domain/ports/speech/RealtimeProvider.js';

interface ApprovalOwner {
  approvalRequestId: string;
  connectionId: string;
  userId: string;
}

export interface NativeApprovalResolution {
  functionName: string;
  status: 'rejected' | 'completed' | 'failed';
  output: unknown;
}

export interface NativeApprovalDecisionResult extends NativeApprovalResolution {
  alreadyResolved: boolean;
  shouldContinueProvider: boolean;
}

/** One decision per authenticated request. A reconnect can retain this store only for the same logical session. */
export class NativeRealtimeApprovalStore<T extends ApprovalOwner> {
  private readonly pending = new Map<string, T>();
  private readonly finished = new Map<string, ApprovalOwner & NativeApprovalResolution>();
  private readonly resolving = new Map<string, Promise<NativeApprovalDecisionResult>>();

  add(checkpoint: T): void {
    this.pending.set(checkpoint.approvalRequestId, checkpoint);
  }

  get(id: string): T | undefined {
    return this.pending.get(id);
  }

  resolved(connectionId: string, input: RealtimeToolApprovalDecisionInput) {
    const prior = this.finished.get(input.approvalRequestId);
    return prior?.connectionId === connectionId && prior.userId === input.userId ? prior : undefined;
  }

  remove(id: string): void {
    this.pending.delete(id);
    this.finished.delete(id);
  }

  clearConnection(connectionId: string): void {
    for (const entry of this.pending.values()) if (entry.connectionId === connectionId) this.remove(entry.approvalRequestId);
    for (const entry of this.finished.values()) if (entry.connectionId === connectionId) this.remove(entry.approvalRequestId);
  }

  async resolve(
    connectionId: string,
    input: RealtimeToolApprovalDecisionInput,
    execute: (checkpoint: T) => Promise<NativeApprovalResolution>,
  ): Promise<NativeApprovalDecisionResult> {
    const id = input.approvalRequestId;
    const prior = this.resolved(connectionId, input);
    if (prior) return { functionName: prior.functionName, output: prior.output, status: prior.status, alreadyResolved: true, shouldContinueProvider: false };

    const checkpoint = this.pending.get(id);
    if (!checkpoint || checkpoint.connectionId !== connectionId || checkpoint.userId !== input.userId) {
      throw new Error('Realtime approval request not found');
    }

    const inFlight = this.resolving.get(id);
    if (inFlight) return { ...await inFlight, alreadyResolved: true, shouldContinueProvider: false };

    const resolution = execute(checkpoint).then(result => {
      const current = this.pending.get(id) === checkpoint;
      if (current) {
        this.pending.delete(id);
        this.finished.set(id, { connectionId, userId: input.userId, approvalRequestId: id, ...result });
      }
      return { ...result, alreadyResolved: false, shouldContinueProvider: current };
    });
    this.resolving.set(id, resolution);
    try {
      return await resolution;
    } finally {
      this.resolving.delete(id);
    }
  }
}

function stableStringify(value: RunApprovalJsonValue): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    // Approval fingerprints must use the same key order for every server locale.
    const entries = Object.keys(value).sort(compareOrdinalStrings)
      .map(key => JSON.stringify(key) + ':' + stableStringify(value[key]));

    return '{' + entries.join(',') + '}';
  }
  return JSON.stringify(value);
}

export function createNativePendingApproval(
  providerCallId: string,
  toolName: string,
  args: RunApprovalJsonValue,
  summary: string,
  approvalCategory?: string,
  displayArguments?: ToolArgumentDisplay,
): PendingRunApproval {
  return {
    approvalRequestId: randomUUID(), checkpointId: randomUUID(), status: 'pending', summary, createdAt: new Date().toISOString(),
    gatedToolCalls: [{
      providerCallId, toolName, toolArgumentsHash: createHash('sha256').update(stableStringify(args)).digest('hex'),
      summary, approvalCategory, displayArguments, requestedPayloadPreview: displayArguments?.value,
    }],
    completedToolCalls: [],
  };
}
