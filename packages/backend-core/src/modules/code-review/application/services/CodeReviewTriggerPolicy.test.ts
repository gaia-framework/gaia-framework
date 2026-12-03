import { expect } from "chai";
import type { VerifiedGitHubActionsIdentity } from "../ports/GitHubActionsOidcVerifier.js";
import {
  isAutomaticallyExcludedPullRequestAuthor,
  resolveCodeReviewTrigger,
} from "./CodeReviewTriggerPolicy.js";

describe("CodeReviewTriggerPolicy", () => {
  it("accepts pull-request lifecycle events without forcing a rerun", () => {
    expect(resolveCodeReviewTrigger({ identity: identity(), eventAction: "synchronize" }))
      .to.deep.equal({ rerun: false });
  });

  it("treats repeated workflow attempts as explicit reruns", () => {
    expect(resolveCodeReviewTrigger({
      identity: identity({ workflowRunAttempt: 2 }),
      eventAction: "synchronize",
    })).to.deep.equal({ rerun: true });
  });

  it("accepts only the server-known manual action for workflow dispatch", () => {
    const manualIdentity = identity({ eventName: "workflow_dispatch" });
    expect(resolveCodeReviewTrigger({ identity: manualIdentity, eventAction: "manual_rerun" }))
      .to.deep.equal({ rerun: true });
    expect(() => resolveCodeReviewTrigger({ identity: manualIdentity, eventAction: "opened" }))
      .to.throw("Unsupported manual code-review action");
  });

  it("rejects unrelated workflow events and actions", () => {
    expect(() => resolveCodeReviewTrigger({
      identity: identity({ eventName: "push" }),
      eventAction: "opened",
    })).to.throw("Unsupported pull-request event action");
    expect(() => resolveCodeReviewTrigger({ identity: identity(), eventAction: "labeled" }))
      .to.throw("Unsupported pull-request event action");
  });

  it("excludes Dependabot only from automatic pull-request events", () => {
    expect(isAutomaticallyExcludedPullRequestAuthor("dependabot[bot]", identity())).to.equal(true);
    expect(isAutomaticallyExcludedPullRequestAuthor(
      "DEPENDABOT[BOT]",
      identity({ eventName: "workflow_dispatch" }),
    )).to.equal(false);
    expect(isAutomaticallyExcludedPullRequestAuthor("human", identity())).to.equal(false);
  });
});

function identity(overrides: Partial<VerifiedGitHubActionsIdentity> = {}): VerifiedGitHubActionsIdentity {
  return Object.freeze({
    jti: "jti",
    subject: "repo:example-owner/gaia-framework:pull_request",
    repositoryId: "1",
    repositoryOwnerId: "2",
    repository: "example-owner/gaia-framework",
    repositoryOwner: "example-owner",
    eventName: "pull_request_target",
    workflowRunId: "3",
    workflowRunAttempt: 1,
    jobWorkflowRef: `example-owner/gaia-code-review-action/.github/workflows/review.yml@${"a".repeat(40)}`,
    jobWorkflowSha: "a".repeat(40),
    expiresAt: new Date("2026-07-20T00:00:00.000Z"),
    ...overrides,
  });
}
