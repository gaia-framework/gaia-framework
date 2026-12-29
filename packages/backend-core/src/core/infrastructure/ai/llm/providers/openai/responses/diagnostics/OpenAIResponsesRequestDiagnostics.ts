import { createHash } from 'node:crypto';
import type { Responses } from 'openai/resources/responses/responses';
import {
  latencyEnabled,
  observeLatency,
  type LatencyContext,
  type LatencyLogger,
} from '../../../../../../../../shared/utils/diagnostics/LatencyDiagnostics.js';

const MAXIMUM_TOOLS = 256;
const MAXIMUM_SCHEMA_BYTES = 1024 * 1024;

function requestChoiceType(choice: Responses.ResponseCreateParamsNonStreaming['tool_choice']) {
  if (choice === undefined) return 'unspecified';
  if (typeof choice === 'string') return choice;
  return choice.type;
}

/** Fingerprint the final submitted tool shape without retaining names or schemas. */
export function observeOpenAIResponsesRequestShape(
  logger: LatencyLogger | undefined,
  request: Responses.ResponseCreateParamsNonStreaming | Responses.ResponseCreateParamsStreaming,
  context: LatencyContext & { continuationIndex?: number } = {},
): void {
  if (!logger || !latencyEnabled(logger))
    return;

  try {
    const tools = request.tools ?? [];
    const choice = request.tool_choice;
    const choiceType = requestChoiceType(choice);
    const toolChoice = ['unspecified', 'auto', 'none', 'required', 'function', 'custom', 'allowed_tools'].includes(choiceType)
      ? choiceType : 'other';
    const fields = {
      ...context,
      toolCount: tools.length,
      toolChoice
    };

    if (tools.length > MAXIMUM_TOOLS) {
      observeLatency(logger, 'model.request.shape', {
        ...fields,
        toolShapeObserved: false
      });

      return;
    }

    const schemas = JSON.stringify(tools);

    if (Buffer.byteLength(schemas) > MAXIMUM_SCHEMA_BYTES) {
      observeLatency(logger, 'model.request.shape', {
        ...fields,
        toolShapeObserved: false
      });

      return;
    }

    const names = tools.map(tool => tool.type === 'function' || tool.type === 'custom' ? tool.name : tool.type);
    const digest = (value: string) => createHash('sha256').update(value).digest('hex');

    observeLatency(logger, 'model.request.shape', {
      ...fields,
      toolShapeObserved: true,
      toolNamesHash: digest(JSON.stringify(names)),
      toolSchemaHash: digest(schemas),
    });
  } catch { /* Optional diagnostics cannot change request submission. */ }
}
