import { AIExecutionFailure, classifyAIExecutionFailure } from '../../../../../domain/errors/AIExecutionFailure.js';

/** Do not retain raw Meta errors as causes: SDK errors can contain request material. */
export function normalizeMetaError(error: unknown): AIExecutionFailure {
  const status = error && typeof error === 'object' && 'status' in error ? error.status : undefined;
  const access = status === 401 ? ['provider_authentication_failed', 'Meta rejected the configured credentials.']
    : status === 403 ? ['provider_access_denied', 'This Meta account cannot access the selected model.']
    : status === 404 ? ['provider_model_unavailable', 'The selected Meta model is unavailable.'] : undefined;
  if (access) return new AIExecutionFailure({ code: access[0] as AIExecutionFailure['code'], message: access[1],
    category: 'provider_access', statusCode: status === 401 ? 502 : Number(status), retryable: false });
  const normalized = classifyAIExecutionFailure(error);
  return new AIExecutionFailure({ code: normalized.code, message: normalized.message, category: normalized.category,
    statusCode: normalized.statusCode, retryable: normalized.retryable });
}
