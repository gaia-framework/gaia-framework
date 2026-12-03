import { expect } from "chai";
import type { JWTPayload } from "jose";
import {
  GitHubActionsOidcVerificationError,
  parseGitHubActionsClaims,
  resolveGitHubActionsJwksUrl,
  validateApprovedGitHubActionsIdentity,
} from "./GitHubActionsOidcVerifierImpl.js";

const workflowSha = "a".repeat(40);
const workflowRef = `gaia-framework/gaia-code-review-action/.github/workflows/review.yml@${workflowSha}`;
const approvedWorkflows = Object.freeze([{ ref: workflowRef, sha: workflowSha }]);

function claims(overrides: Partial<JWTPayload> = {}): JWTPayload {
  return {
    exp: 1_800_000_000,
    jti: "delivery-1",
    sub: "repo:gaia-framework/acceptance:pull_request",
    repository_id: "123",
    repository_owner_id: "456",
    repository: "gaia-framework/acceptance",
    repository_owner: "gaia-framework",
    event_name: "pull_request_target",
    run_id: "789",
    run_attempt: "2",
    job_workflow_ref: workflowRef,
    job_workflow_sha: workflowSha,
    ...overrides,
  };
}

describe("GitHubActionsOidcVerifierImpl", () => {
  it("parses immutable GitHub identity claims without numeric precision loss", () => {
    const identity = parseGitHubActionsClaims(claims());
    expect(identity.repositoryId).to.equal("123");
    expect(identity.workflowRunAttempt).to.equal(2);
    expect(identity.jobWorkflowSha).to.equal(workflowSha);
    expect(identity.expiresAt.toISOString()).to.equal("2027-01-15T08:00:00.000Z");
  });

  it("rejects numeric repository IDs instead of accepting potentially rounded values", () => {
    expect(() => parseGitHubActionsClaims(claims({ repository_id: 123 }))).to.throw(
      "GitHub OIDC claim repository_id is invalid",
    );
  });

  it("requires the pinned workflow, pull_request_target event, matching subject, and owner", () => {
    const identity = parseGitHubActionsClaims(claims());
    expect(() => validateApprovedGitHubActionsIdentity(identity, approvedWorkflows)).not.to.throw();
    expectCategory(
      () => validateApprovedGitHubActionsIdentity(identity, [{ ref: `${workflowRef}-other`, sha: workflowSha }]),
      "workflow_ref_mismatch",
    );
    expectCategory(
      () => validateApprovedGitHubActionsIdentity({ ...identity, eventName: "pull_request" }, approvedWorkflows),
      "event_mismatch",
    );
    expectCategory(
      () => validateApprovedGitHubActionsIdentity(
        { ...identity, subject: "repo:other/repository:pull_request" },
        approvedWorkflows,
      ),
      "subject_mismatch",
    );
    expectCategory(
      () => validateApprovedGitHubActionsIdentity({ ...identity, repositoryOwner: "other" }, approvedWorkflows),
      "owner_mismatch",
    );
  });

  it("accepts GitHub's immutable repository subject bound to owner and repository IDs", () => {
    const identity = parseGitHubActionsClaims(claims({
      sub: "repo:gaia-framework@456/acceptance@123:pull_request",
    }));

    expect(() => validateApprovedGitHubActionsIdentity(identity, approvedWorkflows)).not.to.throw();
    expectCategory(
      () => validateIdentityWithSubject(identity, "repo:gaia-framework@456/acceptance@999:pull_request"),
      "subject_mismatch",
    );
  });

  it("reports safe workflow mismatch metadata without including token claims", () => {
    const identity = parseGitHubActionsClaims(claims());
    try {
      validateApprovedGitHubActionsIdentity(identity, [{ ref: "other/ref", sha: workflowSha }]);
      expect.fail("Expected workflow mismatch");
    } catch (error) {
      expect(error).to.be.instanceOf(GitHubActionsOidcVerificationError);
      const verificationError = error as GitHubActionsOidcVerificationError;
      expect(verificationError.safeMetadata).to.deep.equal({
        actualWorkflowRef: workflowRef,
        expectedWorkflowRefs: "other/ref",
      });
      expect(verificationError.safeMetadata).not.to.have.property("jti");
      expect(verificationError.safeMetadata).not.to.have.property("subject");
    }
  });

  it("accepts an exact workflow pair from an allowlist without cross-pair mixing", () => {
    const mirrorSha = "b".repeat(40);
    const mirrorRef = `example-owner/gaia-code-review-action/.github/workflows/review.yml@${mirrorSha}`;
    const identity = parseGitHubActionsClaims(claims({
      job_workflow_ref: mirrorRef,
      job_workflow_sha: mirrorSha,
      event_name: "workflow_dispatch",
    }));
    const workflows = Object.freeze([
      ...approvedWorkflows,
      { ref: mirrorRef, sha: mirrorSha },
    ]);

    expect(() => validateApprovedGitHubActionsIdentity(identity, workflows)).not.to.throw();
    expectCategory(
      () => validateApprovedGitHubActionsIdentity({ ...identity, jobWorkflowSha: workflowSha }, workflows),
      "workflow_sha_mismatch",
    );
  });

  it("normalizes GitHub workflow repository identity and SHA casing before authorization", () => {
    const upperSha = "A".repeat(40);
    const identity = parseGitHubActionsClaims(claims({
      job_workflow_ref: `GAIA-FRAMEWORK/GAIA-CODE-REVIEW-ACTION/.github/workflows/review.yml@${upperSha}`,
      job_workflow_sha: upperSha,
    }));

    expect(() => validateApprovedGitHubActionsIdentity(identity, approvedWorkflows)).not.to.throw();
  });

  it("derives the JWKS endpoint from the configured HTTPS issuer", () => {
    expect(resolveGitHubActionsJwksUrl("https://oidc.example.test/custom/").href)
      .to.equal("https://oidc.example.test/custom/.well-known/jwks");
    expect(() => resolveGitHubActionsJwksUrl("http://oidc.example.test")).to.throw(
      "credential-free HTTPS",
    );
    expect(() => resolveGitHubActionsJwksUrl("https://oidc.example.test?redirect=evil"))
      .to.throw("credential-free HTTPS");
  });
});

function expectCategory(action: () => void, category: string): void {
  try {
    action();
    expect.fail(`Expected ${category}`);
  } catch (error) {
    expect(error).to.be.instanceOf(GitHubActionsOidcVerificationError);
    expect((error as GitHubActionsOidcVerificationError).category).to.equal(category);
  }
}

function validateIdentityWithSubject(
  identity: ReturnType<typeof parseGitHubActionsClaims>,
  subject: string,
): void {
  validateApprovedGitHubActionsIdentity({ ...identity, subject }, approvedWorkflows);
}
