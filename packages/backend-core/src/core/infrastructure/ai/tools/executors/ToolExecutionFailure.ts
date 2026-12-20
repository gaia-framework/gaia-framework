import { SubagentBudgetAdmissionSuspended } from '../../../../domain/errors/SubagentBudgetAdmissionSuspended.js';
import { RunRecoveryRequiredError } from '../../../../domain/errors/RunRecoveryRequiredError.js';
import { ZodError } from 'zod';
import { VoiceContextSuspended } from '../../../../domain/errors/VoiceContextSuspended.js';
import { SubagentWaitSuspended } from '../../../../domain/errors/SubagentWaitSuspended.js';
import { OperationCancelledError } from '../../../../domain/errors/OperationCancelledError.js';
import { AppError } from '../../../../../shared/types/errorTypes.js';
import { describeAppErrorForTool } from './AppErrorToolFailure.js';
import { AIExecutionFailure, createAIExecutionFailure } from '../../../../domain/errors/AIExecutionFailure.js';
import { describeWebRetrievalFailure } from './WebRetrievalToolFailure.js';

const AI_FAILURE_CODES = new Set([
  'llm_context_window_exceeded', 'llm_response_incomplete', 'llm_output_limit_reached', 'provider_rate_limited',
  'provider_request_rejected', 'provider_authentication_failed', 'provider_access_denied',
  'provider_model_unavailable', 'provider_unavailable', 'provider_timeout',
  'content_storage_unavailable', 'unsupported_media_input', 'voice_operation_recovery_required',
]);

export type ToolFailureOutcome = "not_executed" | "unknown";

export interface ModelVisibleToolFailure {
  readonly ok: false;
  readonly error: {
    readonly code: string;
    readonly message: string;
    readonly retryable: boolean;
    readonly outcome: ToolFailureOutcome;
  };
}

export interface ToolCallExecutionOutcome<TOutput> {
  readonly callId: string;
  readonly status: "completed" | "failed";
  readonly output: TOutput;
}

export const TOOL_CORRECTION_INSTRUCTION =
  "Review all tool outputs. If the user rejected a tool call, acknowledge the decision and do not request that action again. " +
  "Retry only failed operations that are explicitly safe to retry, " +
  "using corrected arguments. Do not repeat successful calls or operations with an unknown outcome. " +
  "Explain failed operations to the user using their public error messages and any safe next steps. " +
  "Do not invent missing results or speculate about hidden causes.";

export class ToolExecutionFailure extends Error {
  constructor(
    public readonly code: string,
    public readonly retryable: boolean,
    public readonly outcome: ToolFailureOutcome,
    public readonly publicMessage: string,
    options?: { cause?: unknown },
  ) {
    super(publicMessage, options);
    this.name = "ToolExecutionFailure";
  }
}

export function toModelVisibleToolFailure(error: unknown): ModelVisibleToolFailure {
  if (error instanceof SubagentBudgetAdmissionSuspended || error instanceof RunRecoveryRequiredError || error instanceof VoiceContextSuspended || error instanceof SubagentWaitSuspended || error instanceof OperationCancelledError)

    throw error;

  if (error instanceof AIExecutionFailure && error.code === 'operation_cancelled')
    throw error;

  const webFailure = describeWebRetrievalFailure(error);

  if (webFailure) return webFailure;

  if (error instanceof ToolExecutionFailure) {
    return {
      ok: false,
      error: {
        code: sanitizeFailureCode(error.code),
        message: error.publicMessage.slice(0, 300),
        retryable: error.retryable,
        outcome: error.outcome,
      },
    };
  }

  const description = describeToolError(error);

  if (description) {
    return {
      ok: false,
      // A rejection cannot establish whether earlier steps of a composite
      // tool already had side effects. Keep replay conservative.
      error: { ...description, retryable: false, outcome: "unknown" },
    };
  }

  return {
    ok: false,
    error: {
      code: "tool_execution_failed",
      message: "The tool could not be completed safely.",
      retryable: false,
      outcome: "unknown",
    },
  };
}

function describeToolError(error: unknown): { code: string; message: string } | undefined {
  if (error instanceof AppError)
    return describeAppErrorForTool(error);

  if (error instanceof ZodError) {
    return {
      code: 'invalid_tool_arguments',
      message: 'The tool arguments do not match its schema. Check the required fields, types and supported values.',
    };
  }

  if (error instanceof AIExecutionFailure && AI_FAILURE_CODES.has(error.code)) {
    // Reconstruct from the fixed catalog, not an instance's message/cause.
    const failure = createAIExecutionFailure(error.code);

    return { code: failure.code, message: failure.message };
  }

  return undefined;
}

export function sanitizedToolFailureCategory(error: unknown): string {
  if (error instanceof ToolExecutionFailure) {
    return sanitizeFailureCode(error.code);
  }

  if (!(error instanceof Error))
    return "unknown_error";

  return /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(error.name)
    ? error.name
    : "Error";
}

export function sanitizedToolName(toolName: string): string {
  return /^[A-Za-z0-9_-]{1,128}$/.test(toolName)
    ? toolName
    : "invalid_tool_name";
}

function sanitizeFailureCode(code: string): string {
  return /^[a-z][a-z0-9_]{0,63}$/.test(code)
    ? code
    : "tool_execution_failed";
}
