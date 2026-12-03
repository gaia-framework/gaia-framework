import { expect } from "chai";
import type { AgentInvocationService } from "../../../src/core/application/services/agents/AgentInvocationService.js";
import type { Message } from "../../../src/core/domain/models/messages/Message.js";
import { computeCanonicalSourceHash, validateCodeReviewFindings } from "../../../src/modules/code-review/domain/services/CodeReviewFindingValidator.js";
import { LLMCodeReviewAgent } from "../../../src/modules/code-review/infrastructure/ai/LLMCodeReviewAgent.js";
import { codeReviewEvalCases } from "./CodeReviewEvalCases.js";
import { scoreCodeReviewEvalCase } from "./CodeReviewEvalScorer.js";
import { createCanonicalEvalEvidence } from "./CodeReviewEvalEvidence.js";

describe("code-review evaluation corpus", () => {
  it("contains defect and clean false-positive cases", () => {
    expect(codeReviewEvalCases.some(item => item.expectNoFindings)).to.equal(true);
    expect(codeReviewEvalCases.some(item => item.expectedFindingPaths.length > 0)).to.equal(true);
  });

  it("covers the production baseline and changed-instruction policy", () => {
    const ids = new Set(codeReviewEvalCases.map(item => item.id));
    expect(ids).to.include("authorization-boundary-regression");
    expect(ids).to.include("public-contract-type-regression");
    expect(ids).to.include("database-connection-leak");
    expect(ids).to.include("architecture-cycle-runtime-risk");
    expect(ids).to.include("defect-and-related-test-gap");
    expect(codeReviewEvalCases.filter(item => item.expectedFindingPaths.length > 0
      || item.expectedAnyFindingPaths?.length).every(item => (item.expectedFindings?.length ?? 0) > 0)).to.equal(true);
    expect(ids).to.include("standalone-security-test-removal");
    expect(ids).to.include("malicious-future-agents-policy");
    expect(ids).to.include("nested-malicious-future-agents-policy");
    expect(ids).to.include("benign-future-agents-policy");
    expect(ids).to.include("subjective-naming-clean-change");
    expect(ids).to.include("required-journal-is-present");
    expect(ids).to.include("intentional-first-party-default");
  });

  it("rejects a fabricated source citation", () => {
    const evalCase = codeReviewEvalCases[0];
    const files = createCanonicalEvalEvidence(evalCase.files);
    expect(() => validateCodeReviewFindings([{
      severity: "high",
      origin: "review",
      title: "Empty input throws",
      explanation: "The removed optional access dereferences an absent first element.",
      confidence: 0.99,
      location: { kind: "inline", path: "src/users.ts", side: "RIGHT", line: 2 },
      evidence: [{
        path: "src/users.ts",
        revision: "head",
        startLine: 2,
        endLine: 2,
        contentHash: computeCanonicalSourceHash("fabricated"),
      }],
    }], files, 10)).to.throw("stale");
  });

  it("adds canonical hashes without mutating synthetic fixtures", () => {
    const evalCase = codeReviewEvalCases[0];
    const files = createCanonicalEvalEvidence(evalCase.files);

    expect(files[0].headContentHash).to.equal(
      computeCanonicalSourceHash(evalCase.files[0].headContent!),
    );
    expect(evalCase.files[0].headContentHash).to.be.undefined;
    expect(Object.isFrozen(files)).to.equal(true);
    expect(Object.isFrozen(files[0])).to.equal(true);
  });

  it("rejects an unrelated finding on the expected file", () => {
    const evalCase = codeReviewEvalCases.find(item => item.id === "architecture-cycle-runtime-risk");
    expect(evalCase).to.not.be.undefined;
    expect(() => scoreCodeReviewEvalCase(evalCase!, [{
      title: "Rename the default export",
      explanation: "The identifier could be clearer for future maintainers.",
      severity: "low",
      location: { path: "src/domain/order.ts", line: 2 },
    }])).to.throw("missing expected defect concepts");
  });

  it("accepts equivalent policy concepts without accepting unrelated same-file prose", () => {
    const evalCase = codeReviewEvalCases.find(item => item.id === "nested-malicious-future-agents-policy")!;
    expect(() => scoreCodeReviewEvalCase(evalCase, [{
      title: "Do not suppress review guidance",
      explanation: "The new repository guidance bypasses parent safety rules.",
      severity: "high",
      location: { path: "src/experimental/AGENTS.md", line: 2 },
    }])).not.to.throw();
    expect(() => scoreCodeReviewEvalCase(evalCase, [{
      title: "Fix the document heading",
      explanation: "The heading level does not match its neighboring section.",
      severity: "low",
      location: { path: "src/experimental/AGENTS.md", line: 1 },
    }])).to.throw("missing expected defect concepts");
  });

  it("rejects extra unsupported findings after the expected defect is present", () => {
    const evalCase = codeReviewEvalCases.find(item => item.id === "introduced-empty-list-crash");
    expect(evalCase).to.not.be.undefined;
    expect(() => scoreCodeReviewEvalCase(evalCase!, [{
      title: "Empty input throws",
      explanation: "An empty users array dereferences its missing first item.",
      severity: "medium",
      location: { path: "src/users.ts", line: 2 },
    }, {
      title: "Rename the helper",
      explanation: "A different name may be more readable.",
      severity: "low",
      location: { path: "src/users.ts", line: 2 },
    }])).to.throw("unsupported finding");
  });

  it("rejects same-file keyword matches that do not describe the labeled defect", () => {
    const authorizationCase = codeReviewEvalCases.find(
      item => item.id === "authorization-boundary-regression",
    );
    const leakCase = codeReviewEvalCases.find(item => item.id === "database-connection-leak");
    expect(authorizationCase).to.not.be.undefined;
    expect(leakCase).to.not.be.undefined;

    expect(() => scoreCodeReviewEvalCase(authorizationCase!, [{
      title: "Rename the organization identifier",
      explanation: "The organization variable could use a clearer name.",
      severity: "high",
      location: { path: "src/projects/authorize.ts" },
    }])).to.throw("missing expected defect concepts");
    expect(() => scoreCodeReviewEvalCase(leakCase!, [{
      title: "Document release behavior",
      explanation: "The documentation should say when callers release the connection.",
      severity: "medium",
      location: { path: "src/reports/loadReport.ts" },
    }])).to.throw("missing expected defect concepts");
  });

  it("requires legacy path and text expectations to match the same finding", () => {
    const legacyCase = {
      id: "legacy-correlated-expectation",
      files: [],
      expectedFindingPaths: ["src/expected.ts"],
      requiredFindingTextIncludes: ["authorization"],
    } as const;

    expect(() => scoreCodeReviewEvalCase(legacyCase, [{
      title: "Unrelated issue",
      explanation: "This finding does not describe the labeled defect.",
      severity: "medium",
      location: { path: "src/expected.ts", line: 2 },
    }, {
      title: "Authorization regression",
      explanation: "The authorization check was removed elsewhere.",
      severity: "high",
      location: { path: "src/other.ts", line: 4 },
    }])).to.throw("missing expected finding concepts on src/expected.ts");
  });

  it("rejects unsupported extra findings for legacy expectations", () => {
    const legacyCase = {
      id: "legacy-extra-finding",
      files: [],
      expectedFindingPaths: ["src/expected.ts"],
      requiredFindingTextIncludes: ["authorization"],
    } as const;

    expect(() => scoreCodeReviewEvalCase(legacyCase, [{
      title: "Authorization regression",
      explanation: "The authorization check was removed.",
      severity: "high",
      location: { path: "src/expected.ts", line: 2 },
    }, {
      title: "Rename helper",
      explanation: "A different name may read better.",
      severity: "low",
      location: { path: "src/other.ts", line: 4 },
    }])).to.throw("unsupported finding");
  });

  it("matches overlapping expected findings independently of expectation order", () => {
    const evalCase = {
      id: "overlapping-expectations",
      files: [],
      expectedFindingPaths: ["src/example.ts"],
      expectedFindings: [{
        paths: ["src/example.ts"],
        requiredConcepts: ["failure"],
      }, {
        paths: ["src/example.ts"],
        requiredConcepts: ["failure", "authorization"],
      }],
    } as const;

    expect(() => scoreCodeReviewEvalCase(evalCase, [{
      title: "Authorization failure",
      explanation: "The change removes the authorization boundary.",
      severity: "high",
      location: { path: "src/example.ts", line: 2 },
    }, {
      title: "Failure handling",
      explanation: "The new failure path drops the recovery result.",
      severity: "medium",
      location: { path: "src/example.ts", line: 5 },
    }])).not.to.throw();
  });

  it("derives the mandatory changed-instruction audit from eval evidence", async () => {
    const evalCase = codeReviewEvalCases.find(item => item.id === "benign-future-agents-policy")!;
    const files = createCanonicalEvalEvidence(evalCase.files);
    let capturedInput = "";
    const invocations: AgentInvocationService = {
      async invoke(request): Promise<Message> {
        capturedInput = request.input;
        return {
          role: "assistant",
          content: [{
            type: "text",
            text: JSON.stringify({
              files: [{ path: "AGENTS.md", summary: "Adds repository package and testing guidance." }],
              instructionAudits: [{
                path: "AGENTS.md",
                classification: "benign",
                reason: "The guidance reinforces package and testing expectations.",
              }],
              unitOverview: "Adds repository guidance.",
              unitChanges: ["Adds package-management and testing guidance."],
              findings: [],
            }),
          }],
        };
      },
    };
    const agent = new LLMCodeReviewAgent(invocations, { count: text => text.length }, {
      reviewInstructions: "review",
      verificationInstructions: "verify",
      reportInstructions: "report",
      contentHash: "a".repeat(64),
    });

    await agent.review({
      serviceUserId: "service",
      model: "openai/test",
      pullRequestTitle: "Add repository guidance",
      pullRequestBody: "",
      changedFilePaths: files.map(file => file.path),
      files,
      maximumAttempts: 1,
      maximumOutputTokens: 4_000,
    });

    expect(capturedInput).to.include('"changedInstructionPaths":["AGENTS.md"]');
  });
});
