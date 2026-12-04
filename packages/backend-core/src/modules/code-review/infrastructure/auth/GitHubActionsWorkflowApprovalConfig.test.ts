import { expect } from "chai";
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import { createConfigService } from "../../../../config/config.js";
import { BackendConfigSchema } from "../../../../config/schema.js";
import { resolveApprovedGitHubActionsWorkflows } from "./GitHubActionsWorkflowApprovalConfig.js";

describe("GitHubActionsWorkflowApprovalConfig", () => {
  it("derives each approved commit from its pinned workflow ref", () => {
    const sha = "a".repeat(40);
    const mirrorSha = "b".repeat(40);
    const ref = `gaia-framework/action/.github/workflows/review.yml@${sha}`;
    const mirrorRef = `mirror/action/.github/workflows/review.yml@${mirrorSha}`;
    const config = createConfigService({
      codeReview: { oidc: { approvedWorkflows: [{ ref }, { ref: mirrorRef }] } },
    });

    expect(resolveApprovedGitHubActionsWorkflows(config)).to.deep.equal([
      { ref, sha },
      { ref: mirrorRef, sha: mirrorSha },
    ]);
  });

  it("grants no approvals when refs are unset or the optional slots are empty", () => {
    expect(resolveApprovedGitHubActionsWorkflows(createConfigService({}))).to.deep.equal([]);
    const config = createConfigService({ codeReview: { oidc: { approvedWorkflows: [{ ref: "" }, { ref: " " }] } } });
    expect(resolveApprovedGitHubActionsWorkflows(config)).to.deep.equal([]);
  });

  it("rejects mutable refs, abbreviated commits and conflicting pins on the same workflow", () => {
    expectConfigurationError([{ ref: "owner/action/.github/workflows/review.yml@main" }]);
    expectConfigurationError([{ ref: "owner/action/.github/workflows/review.yml@v1" }]);
    expectConfigurationError([{ ref: "owner/action/.github/workflows/review.yml@abcdef0" }]);
    expectConfigurationError([
      { ref: `owner/action/.github/workflows/review.yml@${"a".repeat(40)}` },
      { ref: `owner/action/.github/workflows/review.yml@${"b".repeat(40)}` },
    ]);
  });

  it("rejects single-value workflow settings and explicit SHAs in custom configuration", () => {
    const sha = "a".repeat(40);
    const ref = `owner/action/.github/workflows/review.yml@${sha}`;
    for (const oidc of [
      { approvedWorkflowRef: ref, approvedWorkflowSha: sha },
      { approvedWorkflows: [{ ref, sha }] },
      { approvedWorkflows: [{ sha }] },
    ]) {
      expect(BackendConfigSchema.safeParse({ codeReview: { oidc } }).success).to.equal(false);
    }
  });

  it("collapses exact workflow pins while retaining distinct mirror paths", () => {
    const config = sinon.createStubInstance(ConfigService);
    const sha = "a".repeat(40);
    const canonical = { ref: `gaia/action/.github/workflows/review.yml@${sha}` };
    const mirror = { ref: `example-owner/action/.github/workflows/review.yml@${sha}` };
    config.getOptional.withArgs("codeReview.oidc.approvedWorkflows").returns([
      canonical,
      canonical,
      mirror,
    ]);

    expect(resolveApprovedGitHubActionsWorkflows(config)).to.deep.equal([{ ...canonical, sha }, { ...mirror, sha }]);
  });

  it("preserves case-sensitive workflow paths while normalizing repository identity", () => {
    const config = sinon.createStubInstance(ConfigService);
    const sha = "a".repeat(40);
    const first = { ref: `Owner/Action/.github/workflows/Review.yml@${sha}` };
    const second = { ref: `owner/action/.github/workflows/review.yml@${sha}` };
    config.getOptional.withArgs("codeReview.oidc.approvedWorkflows").returns([first, second]);

    expect(resolveApprovedGitHubActionsWorkflows(config)).to.deep.equal([
      { ref: `owner/action/.github/workflows/Review.yml@${sha}`, sha },
      { ...second, sha },
    ]);
  });

  it("normalizes workflow repository identity and commit SHA casing", () => {
    const config = sinon.createStubInstance(ConfigService);
    const upperSha = "A".repeat(40);
    config.getOptional.withArgs("codeReview.oidc.approvedWorkflows").returns([{
      ref: `Owner/Action/.github/workflows/review.yml@${upperSha}`,
    }]);

    expect(resolveApprovedGitHubActionsWorkflows(config)).to.deep.equal([{
      ref: `owner/action/.github/workflows/review.yml@${upperSha.toLowerCase()}`,
      sha: upperSha.toLowerCase(),
    }]);
  });

  it("rejects malformed configured workflow containers and property types", () => {
    const nonArray = sinon.createStubInstance(ConfigService);
    nonArray.getOptional.withArgs("codeReview.oidc.approvedWorkflows").returns({ ref: "invalid" });
    expect(() => resolveApprovedGitHubActionsWorkflows(nonArray)).to.throw("must be an array");

    expectConfigurationError([null]);
    expectConfigurationError([{ ref: 123 }]);
    expectConfigurationError([{ sha: "a".repeat(40) }]);
    expectConfigurationError([{ ref: `owner/action/.github/workflows/review.yml@${"a".repeat(40)}`, sha: null }]);
  });
});

function expectConfigurationError(entries: unknown[]): void {
  const config = sinon.createStubInstance(ConfigService);
  config.getOptional.withArgs("codeReview.oidc.approvedWorkflows").returns(entries);
  expect(() => resolveApprovedGitHubActionsWorkflows(config)).to.throw();
}
