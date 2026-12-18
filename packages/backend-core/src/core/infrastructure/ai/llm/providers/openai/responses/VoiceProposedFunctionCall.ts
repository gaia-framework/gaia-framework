import type { ResponseFunctionToolCall } from 'openai/resources/responses/responses.js';
import type { ToolExecutionContext } from '../../../../../../domain/models/tools/ToolExecutionContext.js';
import { voiceProposedTool } from '../../../execution/VoiceProposedTool.js';

export { resumedVoiceAnswer } from '../../../execution/VoiceProposedTool.js';

export function voiceProposedFunctionCall(context: ToolExecutionContext, resuming: boolean): ResponseFunctionToolCall | undefined {
  const proposal = voiceProposedTool(context, resuming);

  if (!proposal) return undefined;

  return { type: 'function_call', call_id: proposal.id, name: proposal.name, arguments: proposal.arguments };
}
