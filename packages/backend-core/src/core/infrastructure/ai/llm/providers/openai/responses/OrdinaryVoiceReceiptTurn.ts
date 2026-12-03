import { Ajv, type ValidateFunction } from 'ajv';
import { isDeepStrictEqual } from 'node:util';
import { observeLatency, type LatencyLogger } from '../../../../../../../shared/utils/diagnostics/LatencyDiagnostics.js';
import { fullFormats } from 'ajv-formats/dist/formats.js';
import type { Responses } from 'openai/resources/responses/responses';
import type { ToolExecutionContext } from '../../../../../../domain/models/tools/ToolExecutionContext.js';
import type { ToolInvocationContentItem } from '../../../../../../domain/models/messages/Message.js';
import type { ToolInvocationService } from '../../../../../../domain/services/tools/ToolInvocationService.js';

const field = 'gaia_use_saved_receipt';
const rootKeywords = new Set(['type', 'properties', 'required', 'additionalProperties', 'description', 'title']);
const validator = new Ajv({ strictTypes: false, formats: fullFormats, addUsedSchema: false });

type ReceiptRequest = {
  runId?: string;
  userId: string;
  conversationId?: string | null;
  toolExecutionContext?: ToolExecutionContext;
  approvalResumeCheckpoint?: unknown;
  assistantContentPrefix?: readonly unknown[];
  outputSchema?: unknown;
  outputFormat?: unknown;
  requireCompleteOutput?: boolean;
};

/** A single ordinary model request may describe how to present a successful, registered tool receipt. */
export class OrdinaryVoiceReceiptTurn {
  private readonly offered = new Map<string, ValidateFunction>();
  private selected?: Responses.ResponseFunctionToolCall;
  private invocationId?: string;
  private freshResult = false;
  private dispatchObserved = false;
  private selection: 'marker_missing' | 'marker_declined' | 'invalid_arguments' = 'marker_missing';

  private constructor(private readonly context: ToolExecutionContext, private readonly logger?: LatencyLogger) { }

  static forRequest(request: ReceiptRequest, logger?: LatencyLogger): OrdinaryVoiceReceiptTurn | undefined {
    const context = request.toolExecutionContext;
    if (!context?.ordinaryVoiceReceiptFunctions || !context.voiceTaskCoordination || !request.runId
      || request.runId !== context.runId || request.userId !== context.userId || !request.conversationId
      || request.conversationId !== context.conversation?.id || context.firstToolProposal || context.voiceAnswerOnResume
      || request.approvalResumeCheckpoint || request.assistantContentPrefix?.length || request.outputFormat
      || request.outputSchema || request.requireCompleteOutput || context.executionSession?.toolRoundBudget.consumed) {
      if (context?.voiceTaskCoordination && !context.firstToolProposal && !request.approvalResumeCheckpoint)
        observeLatency(logger, 'voice.ordinary_receipt', { runId: request.runId,
          reason: context.ordinaryVoiceReceiptFunctions ? 'run_ineligible' : 'no_registered_coverage' });
      return undefined;
    }

    return new OrdinaryVoiceReceiptTurn(context, logger);
  }

  observe(reason: 'multiple_calls' | 'other_output' | 'execution_failed' | 'approval_required'): void {
    observeLatency(this.logger, 'voice.ordinary_receipt', { runId: this.context.runId, reason });
  }

  /** Augment only simple closed schemas on the actual outgoing provider request. */
  offer(request: Responses.ResponseCreateParamsNonStreaming): Responses.ResponseCreateParamsNonStreaming {
    this.offered.clear();
    if (!request.tools?.length || (request.text?.format && request.text.format.type !== 'text')) return request;

    const names = request.tools.flatMap(tool => tool.type === 'function' ? [tool.name] : []);
    const tools = request.tools.map(tool => {
      if (tool.type !== 'function' || tool.strict) return tool;

      const coverage = this.context.ordinaryVoiceReceiptFunctions;
      if (!coverage || !Object.hasOwn(coverage, tool.name) || !this.context.selectedFunctionNames?.includes(tool.name)
        || names.indexOf(tool.name) !== names.lastIndexOf(tool.name)) return tool;

      const result = coverage[tool.name];
      const description = (typeof result === 'string' ? result : result.answer).trim();
      const schema = tool.parameters;
      if (!description || !schema || schema.type !== 'object' || schema.additionalProperties !== false
        || Object.keys(schema).some(key => !rootKeywords.has(key))) return tool;

      const properties: unknown = schema.properties;
      if (!properties || typeof properties !== 'object' || Array.isArray(properties) || Object.hasOwn(properties, field)) return tool;
      try {
        this.offered.set(tool.name, validator.compile(schema));
      } catch {
        return tool;
      } finally {
        validator.removeSchema(schema);
      }
      const usesReceipt = typeof result === 'string';
      const presentation = 'Decide how to report this call after it succeeds. Set true only when this one call fulfills the entire accepted user request and application instructions, and '
        + (usesReceipt ? 'its saved receipt reports every needed quantity, modifier and other requested detail.' : 'the verified result reports every requested detail.')
        + ' Set false for an explanation, comparison, another step, special format or uncertainty. '
        + (usesReceipt ? 'The receipt reports: ' : 'The result reports: ') + description;

      return { ...tool, parameters: { ...schema, required: [...(Array.isArray(schema.required) ? schema.required : []), field],
        properties: { ...properties, [field]: { type: 'boolean', description: presentation } } } };
    });

    return this.offered.size ? { ...request, tools } : request;
  }

  /** Remove transport metadata before displaying, checking permission, executing or checkpointing the call. */
  canonicalCall(wire: Responses.ResponseFunctionToolCall): Responses.ResponseFunctionToolCall {
    const validate = this.offered.get(wire.name);
    if (!validate) return wire;

    let args: Record<string, unknown>;
    try {
      args = JSON.parse(wire.arguments);
    } catch {
      // Preserve the executor's invalid-JSON path. Malformed provider metadata cannot be safely separated for display.
      return wire.arguments.includes(field) ? { ...wire, arguments: '[invalid function arguments]' } : wire;
    }
    if (!args || typeof args !== 'object' || Array.isArray(args) || !Object.hasOwn(args, field)) return wire;

    const useReceipt = args[field] === true;
    delete args[field];
    if (useReceipt && validate(args)) this.selected = wire;
    else this.selection = useReceipt ? 'invalid_arguments' : 'marker_declined';

    return { ...wire, arguments: JSON.stringify(args) };
  }

  started(call: Responses.ResponseFunctionToolCall, item?: ToolInvocationContentItem): void {
    if (this.selected?.call_id === call.call_id && item?.status === 'started' && item.functionName === call.name)
      this.invocationId = item.toolInvocationId;
  }

  observeExecution(call: Responses.ResponseFunctionToolCall) {
    if (!this.invocationId || this.selected?.call_id !== call.call_id) return undefined;
    const requested: unknown = JSON.parse(call.arguments);
    return (dispatched: Readonly<Record<string, unknown>>) => {
      this.dispatchObserved = true;
      this.freshResult = isDeepStrictEqual(requested, dispatched);
    };
  }

  /** Match the provider's completed output to the choice observed on the executed call. */
  savedAnswer(response: Responses.Response | undefined, update: ToolInvocationContentItem,
    invocations?: Pick<ToolInvocationService, 'readVoiceReceipt' | 'readVoiceAnswer'>): string | undefined {
    const selected = this.selected;
    const finish = (reason: string, answer?: string) => {
      observeLatency(this.logger, 'voice.ordinary_receipt', { runId: this.context.runId, reason });
      return answer;
    };
    if (!this.offered.has(update.functionName)) return finish('function_not_offered');
    if (!selected) return finish(this.selection);
    if (!selected.call_id || (selected.status && selected.status !== 'completed') || response?.status !== 'completed'
      || response.error || response.incomplete_details || !Array.isArray(response.output)) return finish('response_incomplete');
    if (!this.invocationId || update.toolInvocationId !== this.invocationId || update.status !== 'completed'
      || update.functionName !== selected.name) return finish('invocation_mismatch');
    if (!this.freshResult) return finish(this.dispatchObserved ? 'dispatched_arguments_changed' : 'no_fresh_execution');

    const outputs = response.output.filter(item => item.type !== 'reasoning');
    const [call] = outputs;
    if (outputs.length !== 1 || call.type !== 'function_call' || call.name !== selected.name
      || (call.status && call.status !== 'completed') || call.call_id !== selected.call_id || call.arguments !== selected.arguments)
      return finish('provider_output_mismatch');

    const coverage = this.context.ordinaryVoiceReceiptFunctions?.[update.functionName];
    if (typeof coverage === 'object') {
      const answer = invocations?.readVoiceAnswer?.(update);
      return finish(answer ? 'eligible_verified_answer' : 'verified_answer_unavailable', answer);
    }
    const answer = invocations?.readVoiceReceipt?.(update)?.confirmation;

    return finish(answer ? 'eligible_saved_receipt' : 'saved_receipt_unavailable', answer);
  }
}
