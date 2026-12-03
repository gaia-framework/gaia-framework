import Anthropic from "@anthropic-ai/sdk";

export function classifyAnthropicErrorForLogging(error: unknown): string {
  if (error instanceof Anthropic.APIUserAbortError) return "cancelled";
  if (error instanceof Anthropic.APIConnectionTimeoutError) return "timeout";
  if (error instanceof Anthropic.APIConnectionError) return "transport";
  if (error instanceof Anthropic.APIError) {
    if (error.status === 401 || error.status === 403) return "authentication";
    if (error.status === 429) return "rate_limited";
    if (typeof error.status === "number" && error.status >= 500) return "provider_unavailable";
    if (typeof error.status === "number" && error.status >= 400) return "request_rejected";
    return "provider_error";
  }
  return "unexpected";
}
