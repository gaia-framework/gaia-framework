import { expect } from "chai";
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import { createConfigService } from "../../../../config/config.js";
import { resolveApprovedGitHubActionsWorkflows } from "./GitHubActionsWorkflowApprovalConfig.js";

describe("GitHubActionsWorkflowApprovalConfig", () => {
  it("derives each SHA from its pinned ref for both optional environment slots and legacy settings", () => {
    const sha = "a".repeat(40);
    const mirrorSha = "b".repeat(40);
    const legacySha = "c".repeat(40);
    const ref = `gaia-framework/action/.github/workflows/review.yml@${sha}`;
    const mirrorRef = `mirror/action/.github/workflows/review.yml@${mirrorSha}`;
    const legacyRef = `legacy/action/.github/workflows/review.yml@${legacySha}`;
    const config = createConfigService({
      codeReview: { oidc: {
        approvedWorkflows: [{ ref }, { ref: mirrorRef, sha: "" }],
        approvedWorkflowRef: legacyRef,
      } },
    });

    expect(resolveApprovedGitHubActionsWorkflows(config)).to.deep.equal([
      { ref, sha },
      { ref: mirrorRef, sha: mirrorSha },
      { ref: legacyRef, sha: legacySha },
    ]);
  });

  it("combines configured workflows with the legacy pair and ignores empty environment slots", () => {
    const config = sinon.createStubInstance(ConfigService);
    const firstSha = "a".repeat(40);
    const legacySha = "b".repeat(40);
    config.getOptional.withArgs("codeReview.oidc.approvedWorkflows").returns([
      { ref: `gaia-framework/action/.github/workflows/review.yml@${firstSha}`, sha: firstSha },
      { ref: "", sha: "" },
    ]);
    config.getOptionalString.withArgs("codeReview.oidc.approvedWorkflowRef")
      .returns(`example-owner/action/.github/workflows/review.yml@${legacySha}`);
    config.getOptionalString.withArgs("codeReview.oidc.approvedWorkflowSha").returns(legacySha);

    expect(resolveApprovedGitHubActionsWorkflows(config)).to.deep.equal([
      { ref: `gaia-framework/action/.github/workflows/review.yml@${firstSha}`, sha: firstSha },
      { ref: `example-owner/action/.github/workflows/review.yml@${legacySha}`, sha: legacySha },
    ]);
  });

  it("rejects partial, mutable, mismatched, and conflicting workflow entries", () => {
    expectConfigurationError([{ ref: "owner/action/.github/workflows/review.yml@v1" }]);
    expectConfigurationError([{ ref: "owner/action/.github/workflows/review.yml@abcdef0" }]);
    expectConfigurationError([{ ref: "owner/action/.github/workflows/review.yml@main", sha: "a".repeat(40) }]);
    expectConfigurationError([{ ref: "", sha: "a".repeat(40) }]);
    expectConfigurationError([{
      ref: `owner/action/.github/workflows/review.yml@${"a".repeat(40)}`,
      sha: "b".repeat(40),
    }]);
    const ref = `owner/action/.github/workflows/review.yml@${"a".repeat(40)}`;
    expectConfigurationError([{ ref, sha: "a".repeat(40) }, { ref, sha: "b".repeat(40) }]);
    expectConfigurationError([
      {
        ref: `owner/action/.github/workflows/review.yml@${"a".repeat(40)}`,
        sha: "a".repeat(40),
      },
      {
        ref: `owner/action/.github/workflows/review.yml@${"b".repeat(40)}`,
        sha: "b".repeat(40),
      },
    ]);
  });

  it("collapses exact workflow pins while retaining distinct mirror paths", () => {
    const config = sinon.createStubInstance(ConfigService);
    const sha = "a".repeat(40);
    const canonical = { ref: `gaia/action/.github/workflows/review.yml@${sha}`, sha };
    const mirror = { ref: `example-owner/action/.github/workflows/review.yml@${sha}`, sha };
    config.getOptional.withArgs("codeReview.oidc.approvedWorkflows").returns([
      canonical,
      canonical,
      mirror,
    ]);

    expect(resolveApprovedGitHubActionsWorkflows(config)).to.deep.equal([canonical, mirror]);
  });

  it("preserves case-sensitive workflow paths while normalizing repository identity", () => {
    const config = sinon.createStubInstance(ConfigService);
    const sha = "a".repeat(40);
    const first = { ref: `Owner/Action/.github/workflows/Review.yml@${sha}`, sha };
    const second = { ref: `owner/action/.github/workflows/review.yml@${sha}`, sha };
    config.getOptional.withArgs("codeReview.oidc.approvedWorkflows").returns([first, second]);

    expect(resolveApprovedGitHubActionsWorkflows(config)).to.deep.equal([
      { ...first, ref: `owner/action/.github/workflows/Review.yml@${sha}` },
      second,
    ]);
  });

  it("normalizes workflow repository identity and commit SHA casing", () => {
    const config = sinon.createStubInstance(ConfigService);
    const upperSha = "A".repeat(40);
    config.getOptional.withArgs("codeReview.oidc.approvedWorkflows").returns([{
      ref: `Owner/Action/.github/workflows/review.yml@${upperSha}`,
      sha: upperSha,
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

    expectConfigurationError([{ ref: 123, sha: "a".repeat(40) }]);
    expectConfigurationError([{ ref: `owner/action/workflow.yml@${"a".repeat(40)}`, sha: null }]);
  });
});

function expectConfigurationError(entries: unknown[]): void {
  const config = sinon.createStubInstance(ConfigService);
  config.getOptional.withArgs("codeReview.oidc.approvedWorkflows").returns(entries);
  expect(() => resolveApprovedGitHubActionsWorkflows(config)).to.throw();
}
