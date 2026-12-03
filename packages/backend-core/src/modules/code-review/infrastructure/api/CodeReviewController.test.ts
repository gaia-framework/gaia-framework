import { expect } from "chai";
import type { Response } from "express";
import sinon from "sinon";
import type { RequestCodeReviewAppService } from "../../application/services/RequestCodeReviewAppService.js";
import type { CodeReviewAdminAppService } from "../../application/services/CodeReviewAdminAppService.js";
import { CodeReviewValidationError } from "../../domain/models/CodeReviewErrors.js";
import { CodeReviewController } from "./CodeReviewController.js";

describe("CodeReviewController", () => {
  it("returns actionable client errors only for typed validation failures", async () => {
    const validation = createController({
      saveRepository: sinon.stub().rejects(new CodeReviewValidationError("Invalid policy")),
    });
    await validation.controller.saveRepository(
      { userId: "admin", body: {} } as never,
      validation.response as unknown as Response,
    );
    sinon.assert.calledWith(validation.response.status, 400);
    sinon.assert.calledWith(validation.response.json, { error: "Invalid policy" });

    const infrastructure = createController({
      saveRepository: sinon.stub().rejects(new Error("database password leaked here")),
    });
    await infrastructure.controller.saveRepository(
      { userId: "admin", body: {} } as never,
      infrastructure.response as unknown as Response,
    );
    sinon.assert.calledWith(infrastructure.response.status, 503);
    expect(infrastructure.response.json.firstCall.args[0].error).not.to.include("password");
  });

  it("sanitizes unexpected rerun failures while preserving typed validation errors", async () => {
    const validation = createController({
      rerun: sinon.stub().rejects(new CodeReviewValidationError("Review is disabled")),
    });
    await validation.controller.rerun(
      { params: { reviewId: "review-1" } } as never,
      validation.response as unknown as Response,
    );
    sinon.assert.calledWith(validation.response.status, 400);

    const infrastructure = createController({
      rerun: sinon.stub().rejects(new Error("provider payload")),
    });
    await infrastructure.controller.rerun(
      { params: { reviewId: "review-1" } } as never,
      infrastructure.response as unknown as Response,
    );
    sinon.assert.calledWith(infrastructure.response.status, 503);
    expect(infrastructure.response.json.firstCall.args[0]).to.deep.equal({
      error: "Code review is temporarily unavailable",
    });
  });

  it("does not expose untyped trigger errors that resemble validation messages", async () => {
    const response = {
      status: sinon.stub().returnsThis(),
      json: sinon.stub(),
    };
    const controller = new CodeReviewController({
      request: sinon.stub().rejects(new Error("database must be available; internal-host")),
    } as unknown as RequestCodeReviewAppService, {} as CodeReviewAdminAppService);

    await controller.trigger({
      githubActionsIdentity: { repositoryId: "1" },
      body: { pullRequestNumber: 1, eventAction: "opened" },
    } as never, response as unknown as Response);

    sinon.assert.calledWith(response.status, 503);
    expect(response.json.firstCall.args[0]).to.deep.equal({
      error: "Code review is temporarily unavailable",
    });
  });

  it("sanitizes infrastructure failures from every read and cancellation endpoint", async () => {
    const failure = new Error("private provider details");
    const setup = createController({
      listInstallations: sinon.stub().rejects(failure),
      listRepositories: sinon.stub().rejects(failure),
      listAccessibleRepositories: sinon.stub().rejects(failure),
      listReviews: sinon.stub().rejects(failure),
      cancel: sinon.stub().rejects(failure),
    });
    const response = setup.response as unknown as Response;

    await setup.controller.listInstallations({} as never, response);
    await setup.controller.listRepositories({} as never, response);
    await setup.controller.listAccessibleRepositories(
      { params: { installationId: "installation-1" } } as never,
      response,
    );
    await setup.controller.listReviews({ query: {} } as never, response);
    await setup.controller.cancel({ params: { reviewId: "review-1" } } as never, response);

    expect(setup.response.status.getCalls().map(call => call.args[0])).to.deep.equal([
      503,
      503,
      503,
      503,
      503,
    ]);
    for (const call of setup.response.json.getCalls()) {
      expect(call.args[0].error).not.to.include("provider");
    }
  });
});

function createController(adminMethods: Record<string, sinon.SinonStub>) {
  const response = {
    status: sinon.stub(),
    json: sinon.stub(),
    sendStatus: sinon.stub(),
    send: sinon.stub(),
  };
  response.status.returns(response);
  return {
    controller: new CodeReviewController(
      {} as RequestCodeReviewAppService,
      adminMethods as unknown as CodeReviewAdminAppService,
    ),
    response,
  };
}
