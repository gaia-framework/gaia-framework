import { expect } from "chai";
import type { CodeReviewRepository } from "../../domain/ports/CodeReviewRepository.js";
import type { GitHubCodeReviewGateway } from "../ports/GitHubCodeReviewGateway.js";
import { settleFailedCheckPublication } from "./CodeReviewCheckFailureHandler.js";

describe("CodeReviewCheckFailureHandler", () => {
  it("attempts every cleanup and surfaces remote Check settlement failures", async () => {
    const original = new Error("durable acknowledgement failed");
    let publicationCompleted = false;
    let failed = false;
    const repository = {
      async completePublication() {
        publicationCompleted = true;
        return true;
      },
      async fail() { failed = true; },
    } as unknown as CodeReviewRepository;
    const github = {
      async completeCheck() { throw new Error("remote Check cleanup failed"); },
    } as unknown as GitHubCodeReviewGateway;

    let thrown: unknown;
    try {
      await settleFailedCheckPublication({
        repository,
        github,
        settings: {} as never,
        reviewId: "review-1",
        publicationLeaseToken: "publication-lease",
        checkRunId: "check-1",
        summary: "Unable to enqueue review.",
        failure: original,
      });
    } catch (error) {
      thrown = error;
    }

    expect(publicationCompleted).to.equal(true);
    expect(failed).to.equal(true);
    expect(thrown).to.be.instanceOf(AggregateError);
    expect((thrown as AggregateError).cause).to.equal(original);
    expect((thrown as AggregateError).errors.map(error => (error as Error).message)).to.deep.equal([
      "durable acknowledgement failed",
      "remote Check cleanup failed",
    ]);
  });

  it("attempts every cleanup when an adapter throws synchronously", async () => {
    const original = new Error("durable acknowledgement failed");
    let failed = false;
    let completed = false;
    const repository = {
      completePublication() { throw new Error("synchronous publication failure"); },
      async fail() { failed = true; },
    } as unknown as CodeReviewRepository;
    const github = {
      async completeCheck() { completed = true; },
    } as unknown as GitHubCodeReviewGateway;

    let thrown: unknown;
    try {
      await settleFailedCheckPublication({
        repository,
        github,
        settings: {} as never,
        reviewId: "review-1",
        publicationLeaseToken: "publication-lease",
        checkRunId: "check-1",
        summary: "Unable to enqueue review.",
        failure: original,
      });
    } catch (error) {
      thrown = error;
    }

    expect(failed).to.equal(false);
    expect(completed).to.equal(false);
    expect(thrown).to.be.instanceOf(AggregateError);
    expect((thrown as AggregateError).errors.map(error => (error as Error).message)).to.deep.equal([
      "durable acknowledgement failed",
      "synchronous publication failure",
    ]);
  });

  it("does not fail the review when publication ownership cannot be terminalized", async () => {
    const errors: string[] = [];
    const repository = {
      async completePublication() {
        errors.push("complete-publication");
        throw new Error("publication cleanup unavailable");
      },
      async fail() {
        errors.push("fail");
        throw new Error("review cleanup unavailable");
      },
    } as unknown as CodeReviewRepository;

    let thrown: unknown;
    try {
      await settleFailedCheckPublication({
        repository,
        github: {} as GitHubCodeReviewGateway,
        settings: {} as never,
        reviewId: "review-1",
        publicationLeaseToken: "publication-lease",
        summary: "Unable to enqueue review.",
        failure: new Error("acknowledgement failed"),
      });
    } catch (error) {
      thrown = error;
    }

    expect(errors).to.deep.equal(["complete-publication"]);
    expect((thrown as AggregateError).errors.map(error => (error as Error).message)).to.deep.equal([
      "acknowledgement failed",
      "publication cleanup unavailable",
    ]);
  });

  it("leaves a review owned by another publication claimant unchanged", async () => {
    let failed = false;
    let completed = false;
    const repository = {
      async completePublication() { return false; },
      async fail() { failed = true; },
    } as unknown as CodeReviewRepository;
    const github = {
      async completeCheck() { completed = true; },
    } as unknown as GitHubCodeReviewGateway;

    await settleFailedCheckPublication({
      repository,
      github,
      settings: {} as never,
      reviewId: "review-1",
      publicationLeaseToken: "stale-publication-lease",
      checkRunId: "check-1",
      summary: "Unable to enqueue review.",
      failure: new Error("acknowledgement failed"),
    });

    expect(failed).to.equal(false);
    expect(completed).to.equal(false);
  });

  it("surfaces a durable review failure after owned publication terminalization succeeds", async () => {
    const repository = {
      async completePublication() { return true; },
      async fail() { throw new Error("review cleanup unavailable"); },
    } as unknown as CodeReviewRepository;

    let thrown: unknown;
    try {
      await settleFailedCheckPublication({
        repository,
        github: {} as GitHubCodeReviewGateway,
        settings: {} as never,
        reviewId: "review-1",
        publicationLeaseToken: "publication-lease",
        summary: "Unable to enqueue review.",
        failure: new Error("acknowledgement failed"),
      });
    } catch (error) {
      thrown = error;
    }

    expect((thrown as AggregateError).errors.map(error => (error as Error).message)).to.deep.equal([
      "acknowledgement failed",
      "review cleanup unavailable",
    ]);
  });

  it("terminalizes publication ownership before failing the review", async () => {
    const operations: string[] = [];
    const repository = {
      async completePublication(
        _reviewId: string,
        _kind: string,
        _idempotencyKey: string,
        _leaseToken: string,
        remoteId?: string,
      ) {
        operations.push(`publication:${remoteId}`);
        return true;
      },
      async fail() {
        operations.push("review");
        return true;
      },
    } as unknown as CodeReviewRepository;
    const github = {
      async completeCheck() {
        operations.push("check");
      },
    } as unknown as GitHubCodeReviewGateway;

    await settleFailedCheckPublication({
      repository,
      github,
      settings: {} as never,
      reviewId: "review-1",
      publicationLeaseToken: "publication-lease",
      checkRunId: "check-1",
      summary: "Unable to enqueue review.",
      failure: new Error("acknowledgement failed"),
    });

    expect(operations[0]).to.equal("publication:check-1");
    expect(operations.slice(1)).to.have.members(["review", "check"]);
  });
});
