import { expect } from "chai";
import {
  classifyAIExecutionFailure,
  classifyStoredAIExecutionFailure,
  createAIExecutionFailure,
} from "./AIExecutionFailure.js";
import { LLMContextWindowExceededError } from "./LLMContextWindowExceededError.js";
import { LLMResponseIncompleteError } from "./LLMResponseIncompleteError.js";
import { OperationCancelledError } from "./OperationCancelledError.js";
import { SubagentStateError } from '../models/subagents/Subagent.js';

describe("AIExecutionFailure", () => {
  const cases: Array<[unknown, string, number, boolean]> = [
    [new SubagentStateError('budget_exhausted'), 'subagent_budget_exhausted', 409, false],
    [new SubagentStateError('budget_capacity_unknown'), 'subagent_budget_capacity_unknown', 422, false],
    [new SubagentStateError('budget_pricing_unknown'), 'subagent_budget_pricing_unknown', 422, false],
    [new LLMContextWindowExceededError(), "llm_context_window_exceeded", 422, false],
    [new LLMResponseIncompleteError("stream_terminated_without_completion"), "llm_response_incomplete", 502, true],
    [new LLMResponseIncompleteError("length"), "llm_output_limit_reached", 502, true],
    [new LLMResponseIncompleteError("max_output_tokens"), "llm_output_limit_reached", 502, true],
    [new Error("stream", { cause: new LLMResponseIncompleteError("anthropic_max_tokens") }), "llm_output_limit_reached", 502, true],
    [new OperationCancelledError(), "operation_cancelled", 408, false],
    [{ code: 'voice_operation_recovery_required' }, 'voice_operation_recovery_required', 409, false],
    [{ code: 'subagent_operation_recovery_required' }, 'subagent_operation_recovery_required', 409, false],
    [new Error("upstream", { cause: { code: "audio_too_large", status: 400 } }), "media_input_too_large", 422, false],
    [{ status: 429 }, "provider_rate_limited", 429, true],
    [{ statusCode: 503 }, "provider_unavailable", 503, true],
    [{ category: "timeout" }, "provider_timeout", 504, true],
    [{ status: 400 }, "provider_request_rejected", 422, false],
    [{ code: "tool_preparation_failed" }, "tool_preparation_failed", 422, false],
  ];

  for (const [error, code, statusCode, retryable] of cases) {
    it(`classifies ${code}`, () => {
      const failure = classifyAIExecutionFailure(error);

      expect(failure.code).to.equal(code);
      expect(failure.statusCode).to.equal(statusCode);
      expect(failure.retryable).to.equal(retryable);
      expect(failure.cause).to.equal(error);
    });
  }

  it("does not expose an unknown provider payload", () => {
    const failure = classifyAIExecutionFailure(new Error("secret provider body"));

    expect(failure.code).to.equal("ai_execution_failed");
    expect(failure.message).not.to.contain("secret provider body");
  });

  it("classifies a body-stream reset from its direct cause without exposing transport details", () => {
    const cause = Object.assign(new Error("private endpoint and socket details"), { code: "ECONNRESET" });
    const error = new TypeError("terminated", { cause });
    const failure = classifyAIExecutionFailure(error);

    expect(failure.code).to.equal("provider_unavailable");
    expect(failure.retryable).to.equal(true);
    expect(failure.statusCode).to.equal(503);
    expect(failure.cause).to.equal(error);
    expect(failure.message).not.to.include("private").and.not.to.include("ECONNRESET");
  });

  it("distinguishes transport timeouts and cancellation from a reset", () => {
    const timeout = new TypeError("private", { cause: { code: "UND_ERR_BODY_TIMEOUT" } });
    const cancelled = new OperationCancelledError();
    const cancellation = new Error("private", { cause: cancelled });

    expect(classifyAIExecutionFailure(timeout).code).to.equal("provider_timeout");
    expect(classifyAIExecutionFailure(cancellation).code).to.equal("operation_cancelled");
    expect(classifyAIExecutionFailure(cancellation).retryable).to.equal(false);
  });

  it("ignores unknown, oversized and abort-only cause codes", () => {
    for (const code of ["UND_ERR_PRIVATE_ENDPOINT", "PRIVATE".repeat(100), "UND_ERR_ABORTED"]) {
      const failure = classifyAIExecutionFailure(new TypeError("private", { cause: { code } }));

      expect(failure.code).to.equal("ai_execution_failed");
      expect(failure.message).not.to.include("private").and.not.to.include(code);
    }
  });

  it("classifies OpenAI connection timeout classes by constructor name", () => {
    class APIConnectionTimeoutError extends Error {}

    const timeout = new APIConnectionTimeoutError("request timed out");

    const failure = classifyAIExecutionFailure(timeout);

    expect(failure.code).to.equal("provider_timeout");
    expect(failure.statusCode).to.equal(504);
  });

  it("normalizes declared stream failure codes without trusting their message", () => {
    const failure = classifyAIExecutionFailure({
      code: "provider_rate_limited",
      error: "raw provider payload",
    });

    expect(failure.code).to.equal("provider_rate_limited");
    expect(failure.message).not.to.contain("raw provider payload");
  });

  it('keeps live and stored tool preparation failures safe and distinct from provider rejection', () => {
    const failure = createAIExecutionFailure('tool_preparation_failed', new Error('private-account-and-body-sentinel'));
    const stored = classifyStoredAIExecutionFailure(failure.code);

    expect(classifyAIExecutionFailure(failure)).to.equal(failure);
    expect(stored.message).to.equal(failure.message);
    expect(stored).to.include({ code: 'tool_preparation_failed', retryable: false, category: 'tool_preparation', statusCode: 422 });
    expect(stored.message).to.include('Check the selected account, permissions and arguments');
    expect(stored.message).not.to.include('private-account-and-body-sentinel').and.not.to.include('model provider');
  });

  it("reconstructs safe metadata for stored and legacy Run failures", () => {
    const typed = classifyStoredAIExecutionFailure("provider_timeout");
    const legacy = classifyStoredAIExecutionFailure(undefined);

    expect(typed.code).to.equal("provider_timeout");
    expect(typed.retryable).to.equal(true);
    expect(legacy.code).to.equal("ai_execution_failed");
    expect(legacy.message).not.to.contain("provider");
  });
});
