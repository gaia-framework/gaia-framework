import { LLMContextWindowExceededError } from "./LLMContextWindowExceededError.js";
import { LLMResponseIncompleteError } from "./LLMResponseIncompleteError.js";
import { isOperationCancelledError } from "./OperationCancelledError.js";
import { SubagentStateError } from '../models/subagents/Subagent.js';

export type AIExecutionFailureCode =
  | "subagent_budget_exhausted"
  | "subagent_budget_capacity_unknown"
  | "subagent_budget_pricing_unknown"
  | "run_recovery_required"
  | "workflow_external_writes_suspended"
  | "workspace_command_recovery_required"
  | "run_continuation_unavailable"
  | "context_management_failed"
  | "execution_deadline_exceeded"
  | "tool_round_limit_exceeded"
  | "llm_context_window_exceeded"
  | "llm_response_incomplete"
  | "llm_output_limit_reached"
  | "provider_rate_limited"
  | "provider_request_rejected"
  | "tool_preparation_failed"
  | "provider_authentication_failed"
  | "provider_access_denied"
  | "provider_model_unavailable"
  | "provider_unavailable"
  | "provider_timeout"
  | "operation_cancelled"
  | "content_storage_unavailable"
  | "unsupported_media_input"
  | "media_input_too_large"
  | "voice_operation_recovery_required"
  | "web_citation_unverified"
  | "subagent_operation_recovery_required"
  | "team_decision_required"
  | "ai_execution_failed";

export interface AIExecutionFailureDetails {
  readonly code: AIExecutionFailureCode;
  readonly message: string;
  readonly retryable: boolean;
  readonly category: string;
  readonly statusCode: number;
}

export class AIExecutionFailure extends Error implements AIExecutionFailureDetails {
  readonly code: AIExecutionFailureCode;
  readonly retryable: boolean;
  readonly category: string;
  readonly statusCode: number;

  constructor(details: AIExecutionFailureDetails, options?: { cause?: unknown }) {
    super(details.message, options);
    this.name = "AIExecutionFailure";
    this.code = details.code;
    this.retryable = details.retryable;
    this.category = details.category;
    this.statusCode = details.statusCode;
  }
}

const FAILURE_DETAILS: Record<AIExecutionFailureCode, Omit<AIExecutionFailureDetails, "code">> = {
  web_citation_unverified: {
    message: "GAIA could not verify the answer's web citations against the retrieved sources. The response was not saved as a completed answer. Please try a more specific search.",
    retryable: false,
    category: "evidence_unverified",
    statusCode: 422,
  },
  team_decision_required: {
    message: "The lead tried to finish again without resolving the outstanding team decisions. Review the team plan.",
    retryable: false,
    category: "coordination",
    statusCode: 409,
  },
  subagent_operation_recovery_required: {
    message: "This delegated task stopped after a tool operation began and its continuation is unavailable. Review the saved task and verify the action's outcome before retrying. GAIA did not repeat it automatically.",
    retryable: false,
    category: "operation_recovery_required",
    statusCode: 409,
  },
  subagent_budget_capacity_unknown: {
    message: 'GAIA cannot verify this task budget or model input capacity. Review the captured policy and configure a verified model context ceiling before resuming.',
    retryable: false, category: 'budget_configuration', statusCode: 422,
  },
  subagent_budget_pricing_unknown: {
    message: 'GAIA cannot reserve this model cost budget because its pricing ceiling is unknown or the request uses an unsupported media tariff. Configure verified pricing ceilings before retrying.',
    retryable: false, category: 'budget_configuration', statusCode: 422,
  },
  subagent_budget_exhausted: {
    message: "This task reached its configured shared usage budget. Saved work is retained. The owner can extend the budget and resume a paused Run.",
    retryable: false,
    category: "budget_exhausted",
    statusCode: 409,
  },
  workspace_command_recovery_required: {
    message: 'This Run paused because GAIA could not verify a workspace command outcome from the executor journal. Recorded work and files are retained. Restore the workspace connection and reconcile the unresolved command before resuming; the uncertain action has not been automatically repeated.',
    retryable: false,
    category: 'operation_recovery_required',
    statusCode: 409,
  },
  run_recovery_required: {
    message: 'This Run paused because its saved execution state needs review before it can safely continue. Recorded work has been retained. Verify any unresolved action outcomes before resuming.',
    retryable: false,
    category: 'operation_recovery_required',
    statusCode: 409,
  },
  workflow_external_writes_suspended: {
    message: 'The operator suspended workflow actions. Resume after the deployment is ready.',
    retryable: false,
    category: 'operation_recovery_required',
    statusCode: 409,
  },
  run_continuation_unavailable: {
    message: 'This Run cannot safely resume because its saved model continuation is unavailable. Saved messages and recorded work remain available. Restore the continuation before resuming, or review retained work before starting a new Run.',
    retryable: false,
    category: 'operation_recovery_required',
    statusCode: 409,
  },
  context_management_failed: {
    message: 'This Run paused because its next model context could not be prepared safely. Saved messages and recorded work remain available. Resolve the context problem before resuming; reconnecting alone will not resume execution.',
    retryable: false,
    category: 'context_management_failed',
    statusCode: 422,
  },
  execution_deadline_exceeded: {
    message: 'This Run reached its configured execution deadline. Completed actions and workspace files have been retained.',
    retryable: false,
    category: 'execution_limit',
    statusCode: 422,
  },
  tool_round_limit_exceeded: {
    message: "This Run reached its configured tool-round limit. Completed actions were retained; review the results before continuing.",
    retryable: false,
    category: "execution_limit",
    statusCode: 422,
  },
  voice_operation_recovery_required: {
    message: "This voice task stopped after a tool operation began. Review the saved task and verify the action's outcome before requesting another action. GAIA did not repeat it automatically.",
    retryable: false,
    category: "operation_recovery_required",
    statusCode: 409,
  },
  llm_context_window_exceeded: {
    message: "The selected model does not have enough context for this request. Reduce the conversation or enabled tools, or choose a larger-context model.",
    retryable: false,
    category: "context_window_exceeded",
    statusCode: 422,
  },
  llm_output_limit_reached: {
    message: "The model reached its output limit. Ask for a shorter answer, split the request into steps, or increase the output limit if available.",
    retryable: true,
    category: "response_incomplete",
    statusCode: 502,
  },
  llm_response_incomplete: {
    message: "The model response ended before it completed. Please try again.",
    retryable: true,
    category: "response_incomplete",
    statusCode: 502,
  },
  provider_rate_limited: {
    message: "The model provider is temporarily rate limited. Please try again shortly.",
    retryable: true,
    category: "rate_limited",
    statusCode: 429,
  },
  provider_request_rejected: {
    message: "The model provider rejected this request. Review the selected model and request settings.",
    retryable: false,
    category: "request_rejected",
    statusCode: 422,
  },
  tool_preparation_failed: {
    message: "GAIA could not prepare this tool request. Check the selected account, permissions and arguments. No tool operation was started for this request.",
    retryable: false,
    category: "tool_preparation",
    statusCode: 422,
  },
  provider_unavailable: {
    message: "The selected model provider is temporarily unavailable. Please try again.",
    retryable: true,
    category: "provider_unavailable",
    statusCode: 503,
  },
  provider_authentication_failed: {
    message: "The model provider rejected the configured credentials. Ask your GAIA administrator to check the provider configuration.",
    retryable: false,
    category: "provider_authentication",
    statusCode: 502,
  },
  provider_access_denied: {
    message: "The configured provider account is not permitted to use this model. Ask your GAIA administrator to check model access and API-key restrictions.",
    retryable: false,
    category: "provider_permission",
    statusCode: 403,
  },
  provider_model_unavailable: {
    message: "The selected model is unavailable to the configured provider account or API endpoint. Check model availability or choose another model.",
    retryable: false,
    category: "model_unavailable",
    statusCode: 404,
  },
  provider_timeout: {
    message: "The model provider did not respond in time. Please try again.",
    retryable: true,
    category: "timeout",
    statusCode: 504,
  },
  operation_cancelled: {
    message: "The operation was cancelled.",
    retryable: false,
    category: "cancelled",
    statusCode: 408,
  },
  content_storage_unavailable: {
    message: "Required media could not be stored. Check object storage and try again.",
    retryable: true,
    category: "storage_unavailable",
    statusCode: 503,
  },
  media_input_too_large: {
    message: "This request contains too much media. Try fewer or shorter clips, or start a new chat to exclude earlier recordings.",
    retryable: false,
    category: "media_input_too_large",
    statusCode: 422,
  },
  unsupported_media_input: {
    message: "The selected model path does not support one or more attached media types. Remove the unsupported attachment or choose a compatible input.",
    retryable: false,
    category: "unsupported_media_input",
    statusCode: 422,
  },
  ai_execution_failed: {
    message: "GAIA could not complete this response. Please try again.",
    retryable: true,
    category: "unknown",
    statusCode: 500,
  },
};

export function classifyAIExecutionFailure(error: unknown): AIExecutionFailure {
  if (error instanceof AIExecutionFailure)
    return error;

  const budgetFailure = classifySubagentBudgetFailure(error);

  if (budgetFailure) return budgetFailure;

  if (isOperationCancelledError(error)) {
    return createFailure("operation_cancelled", error);
  }

  if (hasCause(error, (candidate) => candidate instanceof LLMContextWindowExceededError)) {
    return createFailure("llm_context_window_exceeded", error);
  }

  if (hasCause(error, (candidate) => candidate instanceof LLMResponseIncompleteError && candidate.outputLimitReached)) {
    return createFailure("llm_output_limit_reached", error);
  }

  if (hasCause(error, (candidate) => candidate instanceof LLMResponseIncompleteError)) {
    return createFailure("llm_response_incomplete", error);
  }

  const declaredCode = findDeclaredFailureCode(error);

  if (declaredCode) {
    return createFailure(declaredCode, error);
  }

  const facts = collectErrorFacts(error);

  if (hasTimeoutFact(facts) || facts.categories.has("timeout")) {
    return createFailure("provider_timeout", error);
  }

  if (facts.statuses.has(429) || facts.categories.has("rate_limited")) {
    return createFailure("provider_rate_limited", error);
  }

  if (
    [...facts.statuses].some((status) => status >= 500)
    || facts.categories.has("provider_unavailable")
    || facts.categories.has("transport")
    || facts.names.has("APIConnectionError")
    || [...facts.codes].some(code => TRANSPORT_FAILURE_CODES.has(code))
  ) {
    return createFailure("provider_unavailable", error);
  }

  if (
    [...facts.statuses].some((status) => status >= 400 && status < 500)
    || facts.categories.has("request_rejected")
    || facts.categories.has("invalid_response")
  ) {
    return createFailure("provider_request_rejected", error);
  }

  return createFailure("ai_execution_failed", error);
}

function classifySubagentBudgetFailure(error: unknown): AIExecutionFailure | undefined {
  const codes = [
    ['budget_exhausted', 'subagent_budget_exhausted'],
    ['budget_capacity_unknown', 'subagent_budget_capacity_unknown'],
    ['budget_pricing_unknown', 'subagent_budget_pricing_unknown'],
  ] as const;

  for (const [state, code] of codes) {
    if (hasCause(error, candidate => candidate instanceof SubagentStateError && candidate.code === state))
      return createFailure(code, error);
  }

  return undefined;
}

export function createAIExecutionFailure(
  code: AIExecutionFailureCode,
  cause?: unknown,
): AIExecutionFailure {
  return createFailure(code, cause);
}

export function classifyStoredAIExecutionFailure(
  code: string | null | undefined,
  status: "failed" | "cancelled" = "failed",
): AIExecutionFailure {
  if (typeof code === "string" && code in FAILURE_DETAILS) {
    return createFailure(code as AIExecutionFailureCode, undefined);
  }

  return createFailure(
    status === "cancelled" ? "operation_cancelled" : "ai_execution_failed",
    undefined,
  );
}

function findDeclaredFailureCode(error: unknown): AIExecutionFailureCode | undefined {
  for (const candidate of visitErrorChain(error)) {
    if (!candidate || typeof candidate !== "object")
      continue;

    const code = (candidate as { code?: unknown }).code;
    if (code === "audio_too_large") return "media_input_too_large";

    if (typeof code === "string" && code in FAILURE_DETAILS) {
      return code as AIExecutionFailureCode;
    }
  }

  return undefined;
}

function createFailure(code: AIExecutionFailureCode, cause: unknown): AIExecutionFailure {
  return new AIExecutionFailure({ code, ...FAILURE_DETAILS[code] }, { cause });
}

function hasCause(error: unknown, predicate: (candidate: unknown) => boolean): boolean {
  return visitErrorChain(error).some(predicate);
}

function collectErrorFacts(error: unknown): {
  names: Set<string>;
  categories: Set<string>;
  statuses: Set<number>;
  codes: Set<string>;
} {
  const names = new Set<string>();
  const categories = new Set<string>();
  const statuses = new Set<number>();
  const codes = new Set<string>();

  for (const candidate of visitErrorChain(error)) {
    if (!candidate || typeof candidate !== "object")
      continue;

    const record = candidate as Record<string, unknown>;

    if (typeof record.name === "string")
      names.add(record.name);

    const constructorName = (candidate as { constructor?: { name?: unknown } }).constructor?.name;

    if (typeof constructorName === "string")
      names.add(constructorName);

    if (typeof record.category === "string")
      categories.add(record.category);

    if (typeof record.status === "number")
      statuses.add(record.status);

    if (typeof record.statusCode === "number")
      statuses.add(record.statusCode);

    if (typeof record.code === "string"
      && (TRANSPORT_FAILURE_CODES.has(record.code) || TRANSPORT_TIMEOUT_CODES.has(record.code)))
      codes.add(record.code);
  }

  return {
    names,
    categories,
    statuses,
    codes
  };
}

const TRANSPORT_FAILURE_CODES = new Set([
  "ECONNRESET", "ECONNREFUSED", "EPIPE",
  "UND_ERR_SOCKET", "UND_ERR_CLOSED", "UND_ERR_DESTROYED",
  "UND_ERR_REQ_CONTENT_LENGTH_MISMATCH", "UND_ERR_RES_CONTENT_LENGTH_MISMATCH",
]);
const TRANSPORT_TIMEOUT_CODES = new Set([
  "ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT",
]);

function hasTimeoutFact(facts: { names: Set<string>; codes: Set<string> }): boolean {
  return [...facts.names].some((name) => (
    name === "TimeoutError"
    || name === "APIConnectionTimeoutError"
    || name === "APITimeoutError"
  )) || [...facts.codes].some(code => TRANSPORT_TIMEOUT_CODES.has(code));
}

function visitErrorChain(error: unknown, limit = 8): unknown[] {
  const values: unknown[] = [];
  const seen = new Set<unknown>();
  let current = error;

  while (current && values.length < limit && !seen.has(current)) {
    values.push(current);
    seen.add(current);
    current = typeof current === "object" && "cause" in current
      ? (current as { cause?: unknown }).cause
      : undefined;
  }

  return values;
}
