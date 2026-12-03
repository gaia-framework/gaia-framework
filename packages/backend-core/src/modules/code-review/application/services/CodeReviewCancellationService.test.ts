import { expect } from "chai";
import sinon from "sinon";
import type { CodeReview } from "../../domain/models/CodeReview.js";
import type { CodeReviewRepository } from "../../domain/ports/CodeReviewRepository.js";
import type { GitHubCodeReviewGateway } from "../ports/GitHubCodeReviewGateway.js";
import {
  cancelActiveCodeReviews,
  cancelCodeReview,
} from "./CodeReviewCancellationService.js";

describe("CodeReviewCancellationService", () => {
  it("claims every active review before settling its remote Check", async () => {
    const order: string[] = [];
    const repository = {
      listActive: sinon.stub().resolves([
        createReview("review-1", "check-1"),
        createReview("review-2"),
      ]),
      claimCancellation: sinon.stub().callsFake(async () => {
        order.push("claim");
        return true;
      }),
      completeCancellation: sinon.stub().callsFake(async () => {
        order.push("complete");
        return true;
      }),
    } as unknown as CodeReviewRepository;
    const github = {
      cancelCheck: sinon.stub().callsFake(async () => { order.push("github"); }),
    } as unknown as GitHubCodeReviewGateway;

    const count = await cancelActiveCodeReviews({
      repository,
      github,
      settings: settings(),
      repositoryId: "10",
      pullRequestNumber: 6,
    });

    expect(count).to.equal(2);
    expect(order.slice(0, 2)).to.deep.equal(["claim", "claim"]);
    expect(order.filter(item => item === "github")).to.have.length(1);
    expect(order.filter(item => item === "complete")).to.have.length(2);
    sinon.assert.calledTwice(repository.claimCancellation as sinon.SinonStub);
    sinon.assert.calledTwice(repository.completeCancellation as sinon.SinonStub);
  });

  it("claims every active review and settles independent cleanup when one remote Check fails", async () => {
    const repository = {
      listActive: sinon.stub().resolves([
        createReview("review-1", "check-1"),
        createReview("review-2"),
      ]),
      claimCancellation: sinon.stub().resolves(true),
      completeCancellation: sinon.stub().resolves(true),
    } as unknown as CodeReviewRepository;
    const github = {
      cancelCheck: sinon.stub().rejects(new Error("GitHub unavailable")),
    } as unknown as GitHubCodeReviewGateway;

    let failure: unknown;
    try {
      await cancelActiveCodeReviews({
        repository,
        github,
        settings: settings(),
        repositoryId: "10",
        pullRequestNumber: 6,
      });
    } catch (error) {
      failure = error;
    }

    expect((failure as Error).message).to.equal("GitHub unavailable");
    sinon.assert.calledTwice(repository.claimCancellation as sinon.SinonStub);
    sinon.assert.calledOnceWithExactly(repository.completeCancellation as sinon.SinonStub, "review-2");
  });

  it("settles acquired cancellation claims when another claim attempt fails", async () => {
    const repository = {
      listActive: sinon.stub().resolves([
        createReview("review-1", "check-1"),
        createReview("review-2", "check-2"),
      ]),
      claimCancellation: sinon.stub(),
      completeCancellation: sinon.stub().resolves(true),
    } as unknown as CodeReviewRepository;
    (repository.claimCancellation as sinon.SinonStub)
      .onFirstCall().resolves(true)
      .onSecondCall().rejects(new Error("claim unavailable"));
    const github = {
      cancelCheck: sinon.stub().resolves(),
    } as unknown as GitHubCodeReviewGateway;

    let failure: unknown;
    try {
      await cancelActiveCodeReviews({
        repository,
        github,
        settings: settings(),
        repositoryId: "10",
        pullRequestNumber: 6,
      });
    } catch (error) {
      failure = error;
    }

    expect((failure as Error).message).to.equal("claim unavailable");
    sinon.assert.calledOnceWithExactly(
      repository.completeCancellation as sinon.SinonStub,
      "review-1",
    );
    sinon.assert.calledOnceWithExactly(
      github.cancelCheck as sinon.SinonStub,
      sinon.match({ checkRunId: "check-1" }),
    );
  });

  it("does not perform remote cleanup when the cancellation claim is lost", async () => {
    const repository = {
      listActive: sinon.stub().resolves([createReview("review-1", "check-1")]),
      claimCancellation: sinon.stub().resolves(false),
      completeCancellation: sinon.stub().resolves(true),
    } as unknown as CodeReviewRepository;
    const github = { cancelCheck: sinon.stub().resolves() } as unknown as GitHubCodeReviewGateway;

    await cancelActiveCodeReviews({
      repository,
      github,
      settings: settings(),
      repositoryId: "10",
      pullRequestNumber: 6,
    });

    sinon.assert.calledOnceWithExactly(repository.claimCancellation as sinon.SinonStub, "review-1");
    sinon.assert.notCalled(github.cancelCheck as sinon.SinonStub);
  });

  it("claims a single review before settling and finalizing it", async () => {
    const order: string[] = [];
    const repository = {
      claimCancellation: sinon.stub().callsFake(async () => {
        order.push("claim");
        return true;
      }),
      completeCancellation: sinon.stub().callsFake(async () => {
        order.push("complete");
        return true;
      }),
    } as unknown as CodeReviewRepository;
    const github = {
      cancelCheck: sinon.stub().callsFake(async () => { order.push("github"); }),
    } as unknown as GitHubCodeReviewGateway;

    expect(await cancelCodeReview({
      repository,
      github,
      settings: settings(),
      review: createReview("review-1", "check-1"),
    })).to.equal(true);
    expect(order).to.deep.equal(["claim", "github", "complete"]);
  });

  it("completes a superseded review's Check with the superseded reason", async () => {
    const repository = {
      claimCancellation: sinon.stub().resolves(true),
      completeCancellation: sinon.stub().resolves(true),
    } as unknown as CodeReviewRepository;
    const github = {
      cancelCheck: sinon.stub().resolves(),
    } as unknown as GitHubCodeReviewGateway;
    const review = Object.freeze({
      ...createReview("review-1", "check-1"),
      status: "cancelling" as const,
      supersededByReviewId: "review-2",
    });

    await cancelCodeReview({ repository, github, settings: settings(), review });

    sinon.assert.calledOnceWithExactly(github.cancelCheck as sinon.SinonStub, {
      settings: settings(),
      checkRunId: "check-1",
      reason: "superseded",
    });
  });
});

function createReview(id: string, checkRunId?: string): CodeReview {
  return Object.freeze({
    id,
    provider: "github",
    repositoryId: "10",
    pullRequestNumber: 6,
    revision: { baseRevision: "base", headRevision: "head", mergeBaseRevision: "merge-base" },
    effectivePolicyHash: "a".repeat(64),
    reviewGeneration: 1,
    status: "reviewing",
    coverageStatus: "partial",
    mode: "advisory",
    model: "openai/gpt-5.6-terra",
    checkRunId,
    createdAt: new Date("2026-07-20T00:00:00Z"),
    updatedAt: new Date("2026-07-20T00:00:00Z"),
  });
}

function settings() {
  return {
    repositoryId: "10",
    owner: "gaia-framework",
    name: "example",
    installationId: "20",
    appProfile: "codeReview",
  } as never;
}
