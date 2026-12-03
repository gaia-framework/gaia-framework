import { WebRetrievalError, type WebRetrievalErrorCode } from "../../../../domain/errors/WebRetrievalError.js";
import { WebRetrievalProviderError } from "../../../../domain/errors/WebRetrievalProviderError.js";
import type { ModelVisibleToolFailure, ToolFailureOutcome } from "./ToolExecutionFailure.js";

const domainMessages: Record<WebRetrievalErrorCode, { message: string; outcome: ToolFailureOutcome }> = {
  web_disabled: { message: "Web retrieval is disabled. Use available evidence or explain that live verification is unavailable.", outcome: "not_executed" },
  web_requires_durable_run: { message: "This web capability requires an ordinary durable Run.", outcome: "not_executed" },
  web_scope_unavailable: { message: "Web retrieval is unavailable in this conversation scope.", outcome: "not_executed" },
  web_budget_exceeded: { message: "This Run has reached its configured web spending or paid-attempt limit. Use retained evidence or finish without new retrieval.", outcome: "not_executed" },
  web_unavailable: { message: "A prior web attempt is incomplete or has an unknown outcome. Do not repeat this operation.", outcome: "unknown" },
  web_authority_unavailable: { message: "Durable web execution authority is unavailable. Do not repeat a possibly dispatched request.", outcome: "unknown" },
  web_result_not_accepted: { message: "The web result could not be accepted by this Run. Do not repeat the paid operation.", outcome: "unknown" },
  web_cost_estimate_required: { message: "A deployment cost estimate is required before this Run can admit a capped web request.", outcome: "not_executed" },
  web_source_unavailable: { message: "This retained source is unavailable or expired. An explicit refresh of its public URL is required to obtain new evidence.", outcome: "not_executed" },
  web_link_not_found: { message: "That link ID is not present in the retained source. Use an exact link ID returned by that capture.", outcome: "not_executed" },
  web_url_rejected: { message: "The URL is unsupported, private, or credential-bearing. Supply a public HTTP(S) URL without credentials.", outcome: "not_executed" },
};

const providerMessages: Readonly<Record<string, string>> = {
  web_provider_not_configured: "The web provider is not configured.",
  web_provider_timeout: "The web request timed out after dispatch. Its paid outcome may be unknown; do not repeat this operation.",
  web_provider_invalid_or_unavailable: "The web provider response was unavailable. Its paid outcome may be unknown; do not repeat this operation.",
  web_provider_invalid_response: "The web provider returned an invalid response. Do not repeat the paid operation automatically.",
  web_provider_response_too_large: "The web provider response exceeded the allowed size. Do not repeat the paid operation automatically.",
  web_provider_url_mismatch: "The web provider returned a different or unsafe source URL. The result was rejected.",
  web_extraction_failed: "The provider could not extract this page. Explain the missing verification or use another observed source.",
};

export function describeWebRetrievalFailure(error: unknown): ModelVisibleToolFailure | undefined {
  if (error instanceof WebRetrievalError) {
    const description = domainMessages[error.code];

    if (!description) return undefined;

    return { ok: false, error: { code: error.code, ...description, retryable: false } };
  }

  if (!(error instanceof WebRetrievalProviderError)) return undefined;

  const knownMessage = providerMessages[error.code];
  const statusMatch = /^web_provider_http_(\d{3})$/.exec(error.code);
  const code = knownMessage || statusMatch ? error.code : "web_provider_invalid_or_unavailable";
  const message = knownMessage ?? httpMessage(statusMatch ? Number(statusMatch[1]) : undefined);

  // A transport-level retry flag is not authority to spend again on an uncertain paid call.
  return { ok: false, error: { code, message, retryable: false, outcome: "unknown" } };
}

function httpMessage(status?: number): string {
  if (status === 401 || status === 403) return "Web provider authentication or access failed. The deployment must correct its provider configuration.";

  if (status === 429) return "The web provider is rate limited. Do not repeat this paid operation automatically.";

  return "The web provider rejected or could not complete the request. Do not repeat the paid operation automatically.";
}
