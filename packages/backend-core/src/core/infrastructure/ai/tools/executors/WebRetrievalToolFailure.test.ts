import { expect } from "chai";
import { WebRetrievalError } from "../../../../domain/errors/WebRetrievalError.js";
import { WebRetrievalProviderError } from "../../../../domain/errors/WebRetrievalProviderError.js";
import { toModelVisibleToolFailure } from "./ToolExecutionFailure.js";

describe("sanitized managed web failure mapping", () => {
  for (const code of ["web_disabled", "web_budget_exceeded", "web_source_unavailable", "web_url_rejected"] as const) {
    it(`preserves actionable ${code} without advising paid replay`, () => {
      const failure = toModelVisibleToolFailure(new WebRetrievalError(code));

      expect(failure.error).to.include({ code, retryable: false, outcome: "not_executed" });
      expect(failure.error.message).not.to.equal("The tool could not be completed safely.");
    });
  }

  for (const code of ["web_provider_timeout", "web_provider_http_429", "web_provider_invalid_or_unavailable", "web_unavailable"] as const) {
    it(`keeps uncertain ${code} nonretryable despite transport retry hints`, () => {
      const error = code === "web_unavailable" ? new WebRetrievalError(code) : new WebRetrievalProviderError(code, true);
      const failure = toModelVisibleToolFailure(error);

      expect(failure.error).to.include({ code, retryable: false, outcome: "unknown" });
      expect(failure.error.message.toLowerCase()).to.contain("do not repeat");
    });
  }

  it("maps authentication separately and never exposes unknown error payloads", () => {
    expect(toModelVisibleToolFailure(new WebRetrievalProviderError("web_provider_http_401")).error.message).to.contain("authentication");

    const arbitrary = toModelVisibleToolFailure(new WebRetrievalProviderError("raw-secret-provider-payload"));
    const generic = toModelVisibleToolFailure(new Error("raw-secret-provider-payload"));

    expect(JSON.stringify([arbitrary, generic])).not.to.contain("raw-secret");
    expect(arbitrary.error.code).to.equal("web_provider_invalid_or_unavailable");
    expect(generic.error.code).to.equal("tool_execution_failed");
  });
});
