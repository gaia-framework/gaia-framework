import type { RunApprovalRepository } from '../../../../domain/ports/repositories/runs/RunApprovalRepository.js';
import {
  RUN_TOOL_RESULT_CALL_SCAN_LIMIT, RUN_TOOL_RESULT_CHECKPOINT_SCAN_LIMIT,
  type RunToolResultCheckpointPage, type RunToolResultListOptions,
  type RunToolResultListPage, type RunToolResultListPosition,
} from '../../../../domain/models/runs/RunToolResultDiscovery.js';

export async function discoverRunToolResults(
  repository: RunApprovalRepository, runId: string, userId: string, options: RunToolResultListOptions,
): Promise<RunToolResultListPage | null> {
  const limit = options.limit ?? 20;
  const position = options.cursor === undefined ? undefined : decodeCursor(options.cursor, runId);

  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50 || position === null) return null;

  const page = await repository.listOwnedToolResultCheckpoints(runId, userId, position);
  const first = page?.checkpoints[0];

  if (!page || (position && (first?.checkpointId !== position.checkpointId || position.callOffset > first.callCount))) {
    return null;
  }

  return collectResults(runId, page, limit);
}

function collectResults(runId: string, page: RunToolResultCheckpointPage, limit: number): RunToolResultListPage {
  const result: RunToolResultListPage = { results: [] };
  let scanned = 0;

  for (const [index, checkpoint] of page.checkpoints.slice(0, RUN_TOOL_RESULT_CHECKPOINT_SCAN_LIMIT).entries()) {
    for (const [callIndex, call] of checkpoint.calls.entries()) {
      scanned++;

      if (call.executionStatus === 'succeeded' || call.executionStatus === 'failed' || call.executionStatus === 'skipped') {
        result.results.push({
          runId, checkpointId: checkpoint.checkpointId, providerCallId: call.providerCallId,
          toolName: call.toolName, executionStatus: call.executionStatus,
        });
      }

      if (result.results.length === limit || scanned === RUN_TOOL_RESULT_CALL_SCAN_LIMIT) {
        return withNextCursor(result, runId, page, index, checkpoint.callOffset + callIndex + 1);
      }
    }
  }

  return withNextCursor(result, runId, page, RUN_TOOL_RESULT_CHECKPOINT_SCAN_LIMIT - 1, Number.MAX_SAFE_INTEGER);
}

function withNextCursor(
  result: RunToolResultListPage, runId: string, page: RunToolResultCheckpointPage, index: number, callOffset: number,
): RunToolResultListPage {
  const current = page.checkpoints[index];
  const checkpoint = current && callOffset < current.callCount ? current : page.checkpoints[index + 1];

  if (checkpoint && page.throughCheckpointId) {
    result.nextCursor = Buffer.from(JSON.stringify({
      version: 1, runId, throughCheckpointId: page.throughCheckpointId,
      checkpointId: checkpoint.checkpointId, callOffset: checkpoint === current ? callOffset : 0,
    })).toString('base64url');
  }

  return result;
}

function decodeCursor(cursor: string, runId: string): RunToolResultListPosition | null {
  if (typeof cursor !== 'string' || cursor.length > 2048 || !/^[A-Za-z0-9_-]+$/.test(cursor)) return null;

  try {
    return cursorPosition(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')), runId);
  } catch {
    return null;
  }
}

function cursorPosition(value: unknown, runId: string): RunToolResultListPosition | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;

  const record = value as Record<string, unknown>;

  if (record.version !== 1 || record.runId !== runId) return null;
  if (!isCheckpointId(record.checkpointId) || !isCheckpointId(record.throughCheckpointId) || !isCallOffset(record.callOffset)) return null;

  return { checkpointId: record.checkpointId, throughCheckpointId: record.throughCheckpointId, callOffset: record.callOffset };
}

function isCheckpointId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 256;
}

function isCallOffset(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
