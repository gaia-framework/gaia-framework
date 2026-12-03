import { expect } from "chai";
import { classifyAIExecutionFailure, classifyStoredAIExecutionFailure } from "../../../../../domain/errors/AIExecutionFailure.js";
import { normalizeGoogleError } from "./GoogleErrorPolicy.js";

describe("GoogleErrorPolicy", () => {
  for (const [status, code] of [
    [401, "provider_authentication_failed"],
    [403, "provider_access_denied"],
    [404, "provider_model_unavailable"],
  ] as const) {
    it(`preserves a safe non-retryable ${code} through Run classification and storage`, () => {
      const error = Object.assign(new Error("secret key and provider body"), { status });
      const normalized = normalizeGoogleError(error);
      const failure = classifyAIExecutionFailure(normalized);
      expect(failure.code).to.equal(code);
      expect(failure.retryable).to.equal(false);
      expect(failure.message).not.to.contain("secret");
      expect(failure.cause).to.be.undefined;
      expect(classifyStoredAIExecutionFailure(code).message).to.equal(failure.message);
    });
  }

  it("recognizes structured Google invalid-key errors without matching prose", () => {
    const error = Object.assign(new Error(JSON.stringify({ error: { details: [{
      "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "API_KEY_INVALID",
    }] } })), { status: 400 });
    expect(normalizeGoogleError(error)).to.have.property("code", "provider_authentication_failed");
    const prose = Object.assign(new Error("API_KEY_INVALID"), { status: 400 });
    expect(normalizeGoogleError(prose)).to.equal(prose);
  });

  it("does not reinterpret cancellation, quota, transport, or malformed errors", () => {
    for (const error of [
      Object.assign(new Error("cancelled"), { name: "AbortError", status: 403 }),
      { status: 429 }, { status: 503 }, new TypeError("network"),
      Object.assign(new Error("{invalid"), { status: 400 }),
      Object.assign(new Error("x".repeat(16_385)), { status: 400 }),
    ]) expect(normalizeGoogleError(error)).to.equal(error);
  });
});
