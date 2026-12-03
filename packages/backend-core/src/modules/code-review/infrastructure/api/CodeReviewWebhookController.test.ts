import { createHmac } from "node:crypto";
import { expect } from "chai";
import type { Request, Response } from "express";
import sinon from "sinon";
import type { GitHubAppProfileResolver } from "../../../../shared/integrations/github/GitHubAppProfile.js";
import type { CodeReviewGitHubInstallationService } from "../../application/ports/CodeReviewGitHubInstallationService.js";
import type { CodeReviewRuntimeConfig } from "../../application/ports/CodeReviewRuntimeConfig.js";
import {
  CodeReviewCheckRerunRejectedError,
  RerunCodeReviewFromCheckAppService,
} from "../../application/services/RerunCodeReviewFromCheckAppService.js";
import { CodeReviewWebhookController } from "./CodeReviewWebhookController.js";

describe("CodeReviewWebhookController", () => {
  const secret = "code-review-webhook-secret";

  it("verifies and translates a dedicated-App Check action", async () => {
    const reruns = sinon.createStubInstance(RerunCodeReviewFromCheckAppService);
    reruns.rerun.resolves({} as never);
    const { controller, response } = createController(reruns);
    const request = signedRequest(secret, checkPayload());

    await controller.handle(request, response as unknown as Response);

    sinon.assert.calledOnceWithExactly(reruns.rerun, {
      deliveryId: "delivery-1",
      eventAction: "requested_action",
      sourceReviewId: "review-1",
      checkRunId: "900",
      repositoryId: "10",
      repositoryName: "example-owner/gaia-framework",
      installationId: "20",
      sourceHeadRevision: "a".repeat(40),
    });
    sinon.assert.calledWith(response.sendStatus, 202);
  });

  it("routes GitHub's native Check rerequest through the same trusted path", async () => {
    const reruns = sinon.createStubInstance(RerunCodeReviewFromCheckAppService);
    reruns.rerun.resolves({} as never);
    const { controller, response } = createController(reruns);

    await controller.handle(
      signedRequest(secret, checkPayload({ action: "rerequested", requested_action: undefined })),
      response as unknown as Response,
    );

    sinon.assert.calledOnceWithExactly(reruns.rerun, sinon.match({
      eventAction: "rerequested",
      sourceHeadRevision: "a".repeat(40),
    }));
    sinon.assert.calledWith(response.sendStatus, 202);
  });

  it("acknowledges foreign actions and canonical rerun rejections without executing work", async () => {
    const reruns = sinon.createStubInstance(RerunCodeReviewFromCheckAppService);
    const first = createController(reruns);
    await first.controller.handle(
      signedRequest(secret, checkPayload({ requested_action: { identifier: "foreign" } })),
      first.response as unknown as Response,
    );
    sinon.assert.notCalled(reruns.rerun);
    sinon.assert.calledWith(first.response.sendStatus, 202);

    reruns.rerun.rejects(new CodeReviewCheckRerunRejectedError());
    const second = createController(reruns);
    await second.controller.handle(
      signedRequest(secret, checkPayload()),
      second.response as unknown as Response,
    );
    sinon.assert.calledWith(second.response.sendStatus, 202);
    expect(second.response.status.called).to.equal(false);
  });

  it("acknowledges irrelevant signed check-run activity without rerun validation", async () => {
    const reruns = sinon.createStubInstance(RerunCodeReviewFromCheckAppService);
    const { controller, response } = createController(reruns);

    await controller.handle(
      signedRequest(secret, { action: "completed", check_run: { incomplete: true } }),
      response as unknown as Response,
    );

    sinon.assert.notCalled(reruns.rerun);
    sinon.assert.calledWith(response.sendStatus, 202);
    sinon.assert.notCalled(response.status);
  });

  it("rejects numeric provider IDs that cannot be represented losslessly", async () => {
    const reruns = sinon.createStubInstance(RerunCodeReviewFromCheckAppService);
    const { controller, response } = createController(reruns);
    const request = signedRequest(secret, checkPayload({
      repository: {
        id: Number.MAX_SAFE_INTEGER + 1,
        full_name: "example-owner/gaia-framework",
      },
    }));

    await controller.handle(request, response as unknown as Response);

    sinon.assert.notCalled(reruns.rerun);
    sinon.assert.calledWith(response.status, 400);
  });

  it("rejects an invalid signature before parsing or dispatching the event", async () => {
    const reruns = sinon.createStubInstance(RerunCodeReviewFromCheckAppService);
    const { controller, response } = createController(reruns);
    const request = signedRequest("wrong-secret", checkPayload());

    await controller.handle(request, response as unknown as Response);

    sinon.assert.notCalled(reruns.rerun);
    sinon.assert.calledWith(response.status, 401);
  });
});

function createController(reruns: sinon.SinonStubbedInstance<RerunCodeReviewFromCheckAppService>) {
  const profiles: GitHubAppProfileResolver = {
    async resolve() {
      return {
        name: "codeReview",
        appId: "30",
        appSlug: "gaia-code-review-agent",
        webhookSecret: "code-review-webhook-secret",
        privateKey: "unused",
      };
    },
  };
  const installations = {
    record: sinon.stub(),
    requireActive: sinon.stub(),
    list: sinon.stub(),
    reconcile: sinon.stub(),
  } as unknown as CodeReviewGitHubInstallationService;
  const runtime = {
    isEnabled: () => true,
    appProfile: () => "codeReview",
  } as unknown as CodeReviewRuntimeConfig;
  const controller = new CodeReviewWebhookController(profiles, installations, runtime, reruns);
  const response = {
    status: sinon.stub().returnsThis(),
    send: sinon.stub().returnsThis(),
    sendStatus: sinon.stub().returnsThis(),
  };
  return { controller, response };
}

function signedRequest(secret: string, payload: unknown): Request {
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  const headers: Record<string, string> = {
    "x-github-delivery": "delivery-1",
    "x-github-event": "check_run",
    "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`,
  };
  return {
    body,
    header: (name: string) => headers[name.toLowerCase()],
  } as Request;
}

function checkPayload(overrides: Record<string, unknown> = {}) {
  return {
    action: "requested_action",
    check_run: {
      id: 900,
      name: "GAIA Code Review",
      external_id: "review-1",
      head_sha: "a".repeat(40),
      app: { id: 30 },
    },
    repository: { id: 10, full_name: "example-owner/gaia-framework" },
    installation: { id: 20 },
    requested_action: { identifier: "gaia_rereview" },
    ...overrides,
  };
}
