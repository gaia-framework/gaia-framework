export type WebRetrievalErrorCode =
  | "web_disabled"
  | "web_requires_durable_run"
  | "web_scope_unavailable"
  | "web_budget_exceeded"
  | "web_unavailable"
  | "web_authority_unavailable"
  | "web_result_not_accepted"
  | "web_cost_estimate_required"
  | "web_source_unavailable"
  | "web_link_not_found"
  | "web_url_rejected";

/** Domain failures carry fixed codes; adapters own public user/model messages. */
export class WebRetrievalError extends Error {
  constructor(readonly code: WebRetrievalErrorCode) {
    super(code);
    this.name = "WebRetrievalError";
  }
}
