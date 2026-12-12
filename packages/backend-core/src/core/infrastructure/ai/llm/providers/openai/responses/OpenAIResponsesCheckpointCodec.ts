import { ResponseInputItem, ResponseOutputItem } from "openai/resources/responses/responses.js";
import { RunApprovalJsonValue } from "../../../../../../domain/models/runs/RunApproval.js";

const SUPPORTED_RESPONSE_ITEM_TYPES = new Set([
  'message',
  'reasoning',
  'function_call',
  'function_call_output',
  'video_metadata_call',
  'video_read_call',
  'video_metadata_call_output',
  'video_read_call_output',
  'file_search_call',
  'web_search_call',
  'computer_call',
  'computer_call_output',
  'image_generation_call',
  'code_interpreter_call',
  'local_shell_call',
  'local_shell_call_output',
  'shell_call',
  'shell_call_output',
  'apply_patch_call',
  'apply_patch_call_output',
  'tool_search_call',
  'tool_search_output',
  'mcp_call',
  'mcp_list_tools',
  'mcp_approval_request',
  'mcp_approval_response',
  'custom_tool_call',
  'custom_tool_call_output',
  'compaction',
]);

export class InvalidOpenAIResponsesCheckpointError extends Error {
  readonly code = 'invalid_openai_responses_checkpoint';

  constructor(index: number) {
    super(`OpenAI Responses checkpoint item ${index} is malformed or unsupported`);
    this.name = 'InvalidOpenAIResponsesCheckpointError';
  }
}

export function decodeOpenAIResponsesCheckpointItems(
  values: readonly RunApprovalJsonValue[],
): ResponseInputItem[] {
  return values.map((value, index) => {
    if (!isValidCheckpointItem(value)) {
      throw new InvalidOpenAIResponsesCheckpointError(index);
    }

    // This is the single persistence-boundary narrowing point. The domain stores
    // provider-neutral JSON, so the provider item or SDK message shape is validated before restoring
    // the OpenAI SDK union.
    return value as unknown as ResponseInputItem;
  });
}

function isValidCheckpointItem(
  value: RunApprovalJsonValue,
): value is Record<string, RunApprovalJsonValue> {
  if (!isRecord(value)) return false;
  // EasyInputMessage.type is optional in the SDK; preserve this authenticated persisted shape.
  if (!('type' in value)) return isEasyInputMessage(value);
  if (typeof value.type !== 'string' || !SUPPORTED_RESPONSE_ITEM_TYPES.has(value.type)) return false;

  switch (value.type) {
    case 'message':
      return typeof value.role === 'string' &&
        (typeof value.content === 'string' || isObjectArray(value.content));
    case 'reasoning':
      return typeof value.id === 'string' && Array.isArray(value.summary);
    case 'video_metadata_call':
    case 'video_read_call':
      return value.execution === 'client' && !value.file_id && typeof value.call_id === 'string' &&
        typeof value.video_id === 'string' && typeof value.id === 'string' &&
        (value.type === 'video_metadata_call' || value.status === 'completed');
    case 'video_metadata_call_output':
    case 'video_read_call_output':
      return value.execution === 'client' && typeof value.call_id === 'string' &&
        (isRecord(value.output) || (value.type === 'video_read_call_output' && typeof value.output === 'string'));
    case 'function_call':
      return typeof value.call_id === 'string' &&
        typeof value.name === 'string' &&
        typeof value.arguments === 'string';
    case 'function_call_output':
      return typeof value.call_id === 'string' &&
        (typeof value.output === 'string' || isObjectArray(value.output));
    default:
      return typeof value.id === 'string' || typeof value.call_id === 'string';
  }
}

export function toOpenAIResponsesInputItems(
  values: readonly ResponseOutputItem[],
): ResponseInputItem[] {
  // OpenAI documents response output items as reusable response input items.
  // Its generated SDK unions currently differ for a small set of status fields,
  // so keep that compatibility narrowing isolated here.
  return values.flatMap((item): ResponseOutputItem[] => {
    if (item.type !== 'video_read_call' && item.type !== 'video_metadata_call') return [item];
    if (item.execution === 'server') return [];

    // Long-video sampling can return a repeating decimal that exceeds the request validator's precision.
    if (item.type !== 'video_read_call') return [item];
    return [{
      ...item,
      ...(item.frames && { frames: { ...item.frames, fps: Number(item.frames.fps.toFixed(12)) } }),
      ...(typeof item.start_seconds === 'number' && { start_seconds: Number(item.start_seconds.toFixed(9)) }),
      ...(typeof item.end_seconds === 'number' && { end_seconds: Number(item.end_seconds.toFixed(9)) }),
    }];
  }) as unknown as ResponseInputItem[];
}

function isEasyInputMessage(value: Record<string, RunApprovalJsonValue>): boolean {
  return Object.keys(value).every(key => key === 'role' || key === 'content' || key === 'phase')
    && typeof value.role === 'string' && ['user', 'assistant', 'system', 'developer'].includes(value.role)
    && (typeof value.content === 'string' || isObjectArray(value.content))
    && (value.phase === undefined || value.phase === null || value.phase === 'commentary' || value.phase === 'final_answer');
}

function isRecord(value: RunApprovalJsonValue): value is Record<string, RunApprovalJsonValue> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isObjectArray(value: RunApprovalJsonValue): value is Array<Record<string, RunApprovalJsonValue>> {
  return Array.isArray(value) && value.every(isRecord);
}
