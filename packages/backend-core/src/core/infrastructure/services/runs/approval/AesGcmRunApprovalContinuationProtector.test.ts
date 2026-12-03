import { expect } from "chai";
import type { ConfigService } from "@gaia-framework/config";
import type { RunApprovalCheckpoint } from "../../../../domain/models/runs/RunApproval.js";
import { AesGcmRunApprovalContinuationProtector } from "./AesGcmRunApprovalContinuationProtector.js";

const KEY = "ab".repeat(32);

describe("AesGcmRunApprovalContinuationProtector", () => {
  it("rejects shortened authentication tags in both supported envelope versions", () => {
    const protector = createProtector(KEY);
    const bindings = [
      { transport: "direct" as const, model: "model-1" },
      { version: 2 as const, model: "model-1", codecVersion: 3 },
    ];
    for (const binding of bindings) {
      const value = protector.protect({ checkpointId: "checkpoint-1", runId: "run-1",
        provider: "anthropic_messages", binding, continuationDelta: [{ opaque: "state" }] });
      const envelope = value[0] as Record<string, string>;
      for (const length of [4, 8, 12, 13, 14, 15]) {
        const authenticationTag = Buffer.from(envelope.authenticationTag, "base64url").subarray(0, length).toString("base64url");
        expect(() => protector.unprotect({ checkpoint: checkpoint([{ ...envelope, authenticationTag }]), binding }))
          .to.throw("could not be verified");
      }
    }
  });
  it("round-trips exact Anthropic blocks without exposing provider state", () => {
    const protector = createProtector(KEY);
    const continuation = [{
      kind: "anthropic_assistant_message",
      message: {
        role: "assistant",
        content: [{ type: "thinking", thinking: "private", signature: "provider-signature" }],
      },
    }] as const;
    const protectedValue = protector.protect({
      checkpointId: "checkpoint-1",
      runId: "run-1",
      provider: "anthropic_messages",
      binding: { transport: "direct", model: "anthropic/claude-sonnet-5" },
      continuationDelta: continuation as never,
    });

    expect(JSON.stringify(protectedValue)).not.to.contain("provider-signature");
    expect(JSON.stringify(protectedValue)).not.to.contain("private");
    expect(protector.unprotect({
      checkpoint: checkpoint(protectedValue),
      binding: { transport: "direct", model: "anthropic/claude-sonnet-5" },
    })).to.deep.equal(continuation);
  });

  it("fails closed for tampering, a wrong key, or a different binding", () => {
    const protector = createProtector(KEY);
    const protectedValue = protector.protect({
      checkpointId: "checkpoint-1",
      runId: "run-1",
      provider: "anthropic_messages",
      binding: { transport: "direct", model: "model-1" },
      continuationDelta: [{ value: "secret" }],
    });
    const tampered = structuredClone(protectedValue) as Array<Record<string, unknown>>;
    tampered[0].ciphertext = `${String(tampered[0].ciphertext)}A`;

    expect(() => protector.unprotect({
      checkpoint: checkpoint(tampered as never),
      binding: { transport: "direct", model: "model-1" },
    })).to.throw("could not be verified");
    expect(() => createProtector("cd".repeat(32)).unprotect({
      checkpoint: checkpoint(protectedValue),
      binding: { transport: "direct", model: "model-1" },
    })).to.throw("could not be verified");
    expect(() => protector.unprotect({
      checkpoint: checkpoint(protectedValue),
      binding: { transport: "azure_foundry", model: "model-1" },
    })).to.throw("could not be verified");
  });

  it("authenticates version-3 transport identity without accepting a legacy downgrade", () => {
    const protector = createProtector(KEY);
    const binding = { version: 3 as const, model: 'azure/team-sol', codecVersion: 2, transportIdentity: 'ab'.repeat(32) };
    const state = [{ type: 'compaction', id: 'compact-1', encrypted_content: 'provider opaque state' }];
    const protectedValue = protector.protect({ checkpointId: 'checkpoint-1', runId: 'run-1', provider: 'openai_responses', binding, continuationDelta: state });
    expect(protectedValue[0]).to.have.property('version', 3);
    expect(protector.unprotect({ checkpoint: checkpoint(protectedValue, 'openai_responses'), binding })).to.deep.equal(state);
    for (const changed of [
      { ...binding, transportIdentity: 'cd'.repeat(32) }, { ...binding, model: 'openai/gpt-6.1-sol' },
      { version: 2 as const, model: binding.model, codecVersion: binding.codecVersion },
    ]) expect(() => protector.unprotect({ checkpoint: checkpoint(protectedValue, 'openai_responses'), binding: changed })).to.throw('could not be verified');
    const legacy = protector.protect({ checkpointId: 'checkpoint-1', runId: 'run-1', provider: 'openai_responses',
      binding: { version: 2, model: binding.model, codecVersion: binding.codecVersion }, continuationDelta: state });
    expect(() => protector.unprotect({ checkpoint: checkpoint(legacy, 'openai_responses'), binding })).to.throw('could not be verified');
  });

  it("binds version-2 external continuations to the model and codec version", () => {
    const protector = createProtector(KEY);
    const binding = { version: 2 as const, model: "acme/model-1", codecVersion: 3 };
    const protectedValue = protector.protect({
      checkpointId: "checkpoint-1",
      runId: "run-1",
      provider: "external:acme",
      binding,
      continuationDelta: [{ opaque: "provider-state" }],
    });

    expect(JSON.stringify(protectedValue)).not.to.contain("provider-state");
    expect(protectedValue[0]).to.have.property("version", 2);
    expect(protector.unprotect({
      checkpoint: checkpoint(protectedValue, "external:acme"),
      binding,
    })).to.deep.equal([{ opaque: "provider-state" }]);
    expect(() => protector.unprotect({
      checkpoint: checkpoint(protectedValue, "external:acme"),
      binding: { ...binding, codecVersion: 4 },
    })).to.throw("could not be verified");
  });
});

function createProtector(key: string) {
  return new AesGcmRunApprovalContinuationProtector({
    getOptionalString: () => key,
  } as unknown as ConfigService);
}

function checkpoint(
  continuationDelta: RunApprovalCheckpoint["continuationDelta"],
  provider: RunApprovalCheckpoint["provider"] = "anthropic_messages",
): RunApprovalCheckpoint {
  return {
    id: "checkpoint-1",
    runId: "run-1",
    approvalRequestId: "approval-1",
    provider,
    status: "approved",
    baseSnapshotRunId: "run-1",
    baseMessageCount: 1,
    continuationDelta,
    toolCalls: [],
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}
