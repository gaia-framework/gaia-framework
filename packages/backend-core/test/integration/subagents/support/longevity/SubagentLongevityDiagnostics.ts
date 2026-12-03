import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { ChildProcess } from 'node:child_process';
import type { Knex } from 'knex';
import type { PersistedStartRunInput } from '../../../../../src/core/domain/models/runs/RunExecutionSnapshot.js';
import type { RunContinuationState } from '../../../../../src/core/domain/models/runs/RunContinuationState.js';

export async function readLongevityMetadata(db: Knex, runId: string) {
  assert(/^[a-f0-9-]{36}$/.test(runId));
  const snapshot = await db('run_execution_snapshots').where({ runId }).first('payload');
  const payload: PersistedStartRunInput | undefined = snapshot && decode(snapshot.payload);
  const row = await db('run_continuations').where({ runId }).first('state');
  const state: RunContinuationState | undefined = row && decode(row.state);
  const checkpoints = await db('run_approval_checkpoints').where({ runId }).orderBy('createdAt')
    .select('id', 'kind', 'status', 'durableExecution', 'toolCalls');
  const reports = await db('subagent_reports').where({ parentRunId: runId }).orderBy('createdAt')
    .select('id', 'childRunId', 'sequence', 'deliveredBy', 'published');
  const receipts = await db('subagent_report_receipts').where({ parentRunId: runId }).select('receiptId', 'reportIds');
  const invocations = await db('tool_invocations').where({ runId }).select('id', 'functionName', 'status', 'providerRefs');
  const events = await db('run_events').where({ runId }).orderBy('sequence').select('id', 'sequence', 'type');
  const run = await db('runs').where({ id: runId }).first('rootRunId');
  const budget = await db('subagent_roots').where({ rootRunId: run?.rootRunId ?? runId })
    .first('deadlineAt', 'modelRequestCount', 'reservedInputTokens', 'reservedOutputTokens', 'activeCount', 'admissionCount');
  const workspaceRows = await db('workspace_runs').where({ parentRunId: runId }).select('id', 'runnerId', 'durable', 'generation', 'storageId');
  const workspaces = workspaceRows.map(workspace => ({ ...workspace, durable: longevitySqlBoolean(workspace.durable) }));

  return {
    execution: payload?.execution,
    subagentBudget: payload?.subagentBudget,
    subagentCoordination: payload?.subagentCoordination,
    continuation: state ? {
      revision: state.revision,
      rounds: state.rounds,
      compactions: state.compactions,
      checkpointId: state.checkpointId
    } : null,
    budget,
    workspaces,
    checkpoints: checkpoints.map(checkpoint => ({
      id: checkpoint.id,
      kind: checkpoint.kind,
      status: checkpoint.status,
      durableExecution: longevitySqlBoolean(checkpoint.durableExecution),
      calls: decode<Array<{ providerCallId: string; toolName: string; executionStatus: string }>>(checkpoint.toolCalls)
        .map(call => ({
          providerCallId: call.providerCallId,
          toolName: call.toolName,
          executionStatus: call.executionStatus
        }))
    })),
    reports: reports.map(report => ({ ...report, published: longevitySqlBoolean(report.published) })),
    receipts: receipts.map(receipt => ({
      receiptId: receipt.receiptId,
      reportIds: decode<string[]>(receipt.reportIds)
    })),
    invocations: invocations.map(invocation => ({
      id: invocation.id,
      functionName: invocation.functionName,
      status: invocation.status,
      providerCallIds: decode<Array<{ providerToolCallId?: string }>>(invocation.providerRefs ?? [])
        .flatMap(reference => reference.providerToolCallId ? [reference.providerToolCallId] : []),
    })),
    events
  };
}

export type LongevityMetadata = Awaited<ReturnType<typeof readLongevityMetadata>>;

export function requestLongevityMetadata(process: ChildProcess, runId: string): Promise<LongevityMetadata> {
  return requestLongevityIpc(process, { type: 'longevityMetadata', runId });
}

export function requestLongevityIpc<T>(process: ChildProcess, request: Record<string, unknown>, timeoutMs = 15_000): Promise<T> {
  const requestId = randomUUID();

  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      process.off('message', receive);
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('Longevity metadata timed out'));
    }, timeoutMs);
    const receive = (message: unknown) => {
      if (!message || typeof message !== 'object' || !('requestId' in message) || message.requestId !== requestId) return;

      cleanup();

      if ('result' in message) resolve(message.result as T);
      else reject(new Error('Owned longevity metadata unavailable'));
    };

    process.on('message', receive);
    process.send({ ...request, requestId });
  });
}

function decode<T>(value: unknown): T {
  return (typeof value === 'string' ? JSON.parse(value) : value) as T;
}

export function longevitySqlBoolean(value: unknown): boolean {
  assert(value === true || value === false || value === 1 || value === 0, 'Expected an exact PostgreSQL/SQLite boolean');

  return value === true || value === 1;
}
