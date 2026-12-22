const reasons = new Map<string, string>([
  ['insufficient_quota', 'insufficient_quota'], ['insufficient_credits', 'insufficient_quota'],
  ['billing_hard_limit_reached', 'insufficient_quota'], ['context_length_exceeded', 'context_limit_exceeded'],
  ['llm_context_window_exceeded', 'context_limit_exceeded'], ['LLMContextWindowExceededError', 'context_limit_exceeded'],
  ['content_filter', 'content_filtered'], ['content_policy_violation', 'content_filtered'],
  ['rate_limit_exceeded', 'rate_limited'], ['provider_rate_limited', 'rate_limited'],
  ['model_not_found', 'model_unavailable'], ['provider_model_unavailable', 'model_unavailable'],
  ['provider_authentication_failed', 'authentication_failed'], ['invalid_api_key', 'authentication_failed'],
  ['TimeoutError', 'provider_timeout'], ['ETIMEDOUT', 'provider_timeout'], ['provider_timeout', 'provider_timeout'],
  ['APIConnectionTimeoutError', 'provider_timeout'], ['APIConnectionError', 'connection_failed'],
  ['ECONNRESET', 'connection_failed'], ['ECONNREFUSED', 'connection_failed'], ['ENOTFOUND', 'connection_failed'],
]);

function fromStatus(status?: number) {
  if (status === 429) return 'rate_limited';
  if (status === 402) return 'insufficient_quota';
  if (status === 401) return 'authentication_failed';
  if (status === 403) return 'access_denied';
  if (status === 408 || status === 504) return 'provider_timeout';
  if (status && status >= 500) return 'provider_unavailable';
  if (status === 400 || status === 422) return 'invalid_request';
  return 'unknown';
}

/** Never forward vendor messages, arbitrary error codes or raw response data. */
export function providerFailure(error: unknown): { reason: string; httpStatus?: number } {
  try {
    const data = error as { status?: number; statusCode?: number; name?: string; code?: string;
      error?: { code?: string }; cause?: { code?: string } } | null;
    const status = data?.status ?? data?.statusCode;
    const httpStatus = status && Number.isInteger(status) && status >= 400 && status <= 599 ? status : undefined;
    for (const code of [data?.error?.code, data?.code, data?.cause?.code, data?.name]) {
      if (code && reasons.has(code)) return { reason: reasons.get(code)!, httpStatus };
    }

    return { reason: fromStatus(httpStatus), httpStatus };
  } catch {
    return { reason: 'unknown' };
  }
}
