import { expect } from "chai";
import sinon from "sinon";
import type { LoggerService } from "../../../../core/domain/ports/services/LoggerService.js";
import type { GitHubActionsOidcVerifier } from "../../application/ports/GitHubActionsOidcVerifier.js";
import { GitHubActionsOidcMiddleware } from "./GitHubActionsOidcMiddleware.js";

describe("GitHubActionsOidcMiddleware", () => {
  it("does not reinterpret synchronous downstream failures as authentication failures", async () => {
    const identity = { repositoryId: "10" };
    const verifier = { verify: sinon.stub().resolves(identity) } as unknown as GitHubActionsOidcVerifier;
    const logger = { warn: sinon.stub() } as unknown as LoggerService;
    const middleware = new GitHubActionsOidcMiddleware(verifier, logger);
    const response = { status: sinon.stub().returnsThis(), json: sinon.stub() };
    const downstreamFailure = new Error("route failed");

    let failure: unknown;
    try {
      await middleware.authenticate(
        { header: () => "Bearer signed-token" } as never,
        response as never,
        () => { throw downstreamFailure; },
      );
    } catch (error) {
      failure = error;
    }

    expect(failure).to.equal(downstreamFailure);
    sinon.assert.notCalled(response.status);
    sinon.assert.notCalled(logger.warn as sinon.SinonStub);
  });
});
