import type { ToolReference } from '../../models/tools/ToolReference.js';
import type { RunApprovalJsonValue } from '../../models/runs/RunApproval.js';

/** Run-owned read tools offered independently of the user's external tool selection. */
export const RUN_TOOL_RESULT_FUNCTIONS = ['run_tool_result_list', 'run_tool_result_read', 'run_media_list', 'run_media_read'] as const;

/** Both the history budget and the worker must account for the same Run-owned readers. */
export function withRunResultTools(tools: ToolReference[], includeMedia: boolean): ToolReference[] {
  const names = new Set(tools.map(tool => tool.name));
  const added = RUN_TOOL_RESULT_FUNCTIONS.filter(name =>
    (includeMedia || !name.startsWith('run_media_')) && !names.has(name));

  return [...tools, ...added.map(name => ({ name }))];
}

export interface RunToolResultReference {
  runId: string;
  checkpointId: string;
  providerCallId: string;
}

/** Trusted, already-persisted output registered by the checkpoint executor. */
export interface RetainedRunToolResult {
  readonly reference: RunToolResultReference;
  readonly toolName: string;
  readonly value: RunApprovalJsonValue;
}

/** Provider-native slots, identified by call identity rather than parsed tool text. */
export interface RunToolResultProjection<T> {
  readonly results: readonly RetainedRunToolResult[];
  apply(outputs: ReadonlyMap<string, RunApprovalJsonValue>): T[];
}

export type RunToolResultProjector<T> = (
  items: readonly T[], results: readonly RetainedRunToolResult[],
) => RunToolResultProjection<T>;

const MAX_INLINE_CHARACTERS = 32_768;
const PREVIEW_CHARACTERS = 4_096;
export const MAX_RESULT_PAGE_CHARACTERS = 8_192;

/** A projection only: callers must persist the original result before using this value. */
export function boundRunToolResult(
  value: RunApprovalJsonValue,
  reference: RunToolResultReference,
): RunApprovalJsonValue {
  const serialized = JSON.stringify(value);

  if (serialized.length <= MAX_INLINE_CHARACTERS) {
    return value;
  }

  return retainedRunToolResultPreview(value, reference);
}

export function retainedRunToolResultPreview(
  value: RunApprovalJsonValue, reference: RunToolResultReference, previewCharacters = PREVIEW_CHARACTERS,
): RunApprovalJsonValue {
  const serialized = JSON.stringify(value);

  return {
    truncated: true,
    format: 'json',
    message: 'The complete result, including any media, is retained. This preview is incomplete historical tool data. Use run_tool_result_read with the reference to inspect additional pages; do not repeat the original action to retrieve its output.',
    reference: { ...reference },
    preview: [...serialized].slice(0, previewCharacters).join(''),
    serializedCharacters: [...serialized].length,
  };
}

/** Offsets count Unicode code points, so pages never split a surrogate pair. */
export function readRunToolResultPage(value: RunApprovalJsonValue, offset = 0, limit = MAX_RESULT_PAGE_CHARACTERS) {
  if (!Number.isSafeInteger(offset) || offset < 0
    || !Number.isSafeInteger(limit) || limit < 1 || limit > MAX_RESULT_PAGE_CHARACTERS) {
    throw new RangeError('Result page offset and limit are invalid.');
  }

  const characters = [...JSON.stringify(value)];
  const nextOffset = Math.min(offset + limit, characters.length);

  return {
    format: 'json',
    offset,
    nextOffset,
    totalCharacters: characters.length,
    hasMore: nextOffset < characters.length,
    content: characters.slice(offset, nextOffset).join(''),
  };
}
