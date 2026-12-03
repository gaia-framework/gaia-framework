import { createAIExecutionFailure } from "../../../../../domain/errors/AIExecutionFailure.js";
import { isOperationCancelledError } from "../../../../../domain/errors/OperationCancelledError.js";

/** Normalize access failures before SDK payloads reach Runs or API consumers. */
export function normalizeGoogleError(error: unknown): unknown {
  if (isOperationCancelledError(error)) return error;
  const status = readStatus(error);
  if (status === 401 || (status === 400 && hasInvalidApiKeyReason(error))) {
    return createAIExecutionFailure("provider_authentication_failed");
  }
  if (status === 403) return createAIExecutionFailure("provider_access_denied");
  if (status === 404) return createAIExecutionFailure("provider_model_unavailable");
  return error;
}

function hasInvalidApiKeyReason(error: unknown): boolean {
  // The Google SDK retains structured ErrorInfo in its JSON message, not as fields.
  if (!(error instanceof Error) || error.message.length > 16_384) return false;
  try {
    const payload: unknown = JSON.parse(error.message);
    if (!payload || typeof payload !== "object" || !("error" in payload)) return false;
    const detail = payload.error;
    if (!detail || typeof detail !== "object" || !("details" in detail)) return false;
    return Array.isArray(detail.details) && detail.details.some((entry: unknown) => (
      !!entry && typeof entry === "object"
      && "@type" in entry && entry["@type"] === "type.googleapis.com/google.rpc.ErrorInfo"
      && "reason" in entry && ["API_KEY_INVALID", "API_KEY_EXPIRED"].includes(String(entry.reason))
    ));
  } catch {
    return false;
  }
}

export function classifyGoogleErrorForLogging(error: unknown): string {
  if (error instanceof Error && error.name === "AbortError") return "cancelled";
  const status = readStatus(error);
  if (status === 400 || status === 422) return "rejected";
  if (status === 401 || status === 403) return "authentication";
  if (status === 429) return "rate_limit";
  if (status !== undefined && status >= 500) return "provider_unavailable";
  return error instanceof TypeError ? "transport" : "unexpected";
}

function readStatus(error: unknown): number | undefined {
  if (!error || typeof error !== "object") return undefined;
  const status = "status" in error ? error.status : undefined;
  return typeof status === "number" ? status : undefined;
}
