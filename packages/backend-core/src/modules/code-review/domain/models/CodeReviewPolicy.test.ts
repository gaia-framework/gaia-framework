import { expect } from "chai";
import {
  assertValidCodeReviewPolicy,
  computeEffectiveCodeReviewPolicyHash,
  computeCodeReviewPolicyHash,
  type CodeReviewPolicy,
} from "./CodeReviewPolicy.js";

describe("CodeReviewPolicy", () => {
  const policy: CodeReviewPolicy = {
    version: 1,
    mode: "advisory",
    model: "openai/gpt-5.6-terra",
    evidenceMode: "refetch",
    verifier: "required-for-blocking",
    limits: {
      maximumChangedFiles: 500,
      maximumFileBytes: 1_048_576,
      maximumFetchedSourceBytes: 52_428_800,
      maximumChangedLines: 100_000,
      maximumEvidenceTokensPerWorkUnit: 32_000,
      maximumFilesPerWorkUnit: 20,
      maximumAgentAttempts: 2,
      maximumAgentOutputTokens: 4_000,
      maximumFindings: 100,
      maximumInlineComments: 50,
      maximumRepositoryInstructionBytes: 65_536,
      maximumRepositoryInstructionTotalBytes: 262_144,
      maximumRepositoryInstructionDepth: 32,
      maximumRepositoryInstructionCandidates: 512,
      maximumReportInputTokens: 24_000,
      maximumReviewBodyCharacters: 60_000,
      maximumSuggestionLines: 20,
      maximumSuggestionBytes: 8_192,
    },
    generatedPathPatterns: ["**/dist/**"],
  };

  it("hashes equivalent policy objects deterministically", () => {
    const reordered = {
      ...policy,
      limits: { ...policy.limits },
    };
    expect(computeCodeReviewPolicyHash(reordered)).to.equal(computeCodeReviewPolicyHash(policy));
  });

  it("rejects values that JSON cannot serialize", () => {
    expect(() => computeCodeReviewPolicyHash({
      ...policy,
      model: undefined,
    } as unknown as CodeReviewPolicy)).to.throw("unserializable value");
  });

  it("includes the immutable prompt bundle in effective review identity", () => {
    const first = computeEffectiveCodeReviewPolicyHash(policy, "a".repeat(64), "service-1");
    const equivalent = computeEffectiveCodeReviewPolicyHash(
      { ...policy },
      "a".repeat(64),
      "service-1",
    );
    const changedPrompt = computeEffectiveCodeReviewPolicyHash(
      policy,
      "b".repeat(64),
      "service-1",
    );
    const changedServiceUser = computeEffectiveCodeReviewPolicyHash(
      policy,
      "a".repeat(64),
      "service-2",
    );

    expect(equivalent).to.equal(first);
    expect(changedPrompt).to.not.equal(first);
    expect(changedServiceUser).to.not.equal(first);
    expect(() => computeEffectiveCodeReviewPolicyHash(policy, "not-a-digest", "service-1"))
      .to.throw("lowercase SHA-256 digest");
    expect(() => computeEffectiveCodeReviewPolicyHash(policy, "a".repeat(64), " "))
      .to.throw("service user ID");
  });

  it("rejects blocking operation without a verifier", () => {
    expect(() => assertValidCodeReviewPolicy({
      ...policy,
      mode: "blocking",
      verifier: "disabled",
    })).to.throw("requires finding verification");
  });

  it("accepts verification for every advisory finding", () => {
    expect(() => assertValidCodeReviewPolicy({
      ...policy,
      verifier: "always",
    })).not.to.throw();
  });

  it("rejects snapshot mode until a configured encrypted adapter is available", () => {
    expect(() => assertValidCodeReviewPolicy({
      ...policy,
      evidenceMode: "encrypted-snapshot",
    })).to.throw("Encrypted code-review snapshots are not available");
  });

  it("rejects a policy whose required limits are missing", () => {
    const { maximumFilesPerWorkUnit: _omitted, ...limits } = policy.limits;
    expect(() => assertValidCodeReviewPolicy({
      ...policy,
      limits: limits as CodeReviewPolicy["limits"],
    })).to.throw("maximumFilesPerWorkUnit must be a positive integer");
  });

  it("rejects positive integers that cannot be represented safely", () => {
    expect(() => assertValidCodeReviewPolicy({
      ...policy,
      limits: {
        ...policy.limits,
        maximumFetchedSourceBytes: Number.MAX_SAFE_INTEGER + 1,
      },
    })).to.throw("maximumFetchedSourceBytes must be a positive integer");
    expect(() => assertValidCodeReviewPolicy({
      ...policy,
      version: Number.MAX_SAFE_INTEGER + 1,
    })).to.throw("version must be a positive integer");
  });

  it("rejects unknown runtime policy fields and malformed generated patterns", () => {
    expect(() => assertValidCodeReviewPolicy({
      ...policy,
      limits: { ...policy.limits, unexpectedLimit: 1 } as CodeReviewPolicy["limits"],
    })).to.throw("Unknown code-review limit unexpectedLimit");
    expect(() => assertValidCodeReviewPolicy({
      ...policy,
      generatedPathPatterns: ["**/dist/**", "   "],
    })).to.throw("generated path patterns must be non-blank strings");
  });
});
