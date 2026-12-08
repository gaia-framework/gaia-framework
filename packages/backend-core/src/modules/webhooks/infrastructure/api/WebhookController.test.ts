import sinon from "sinon";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { githubObservation } from "../../domain/models/GitHubPullRequestObservation.js";
import { WebhookController } from "./WebhookController.js";
import { LoggerService } from "../../../../core/domain/ports/services/LoggerService.js";
import { ConfigService } from "@gaia-framework/config";
import { WebhookAppService } from "../../application/services/WebhookAppService.js";
import { Response, Request } from "express";
import { Webhooks } from "@octokit/webhooks";
import { WinstonLoggerService } from "../../../../core/infrastructure/services/logging/WinstonLoggerService.js";

describe("WebhookController", () => {
  let loggerService: sinon.SinonStubbedInstance<LoggerService>;
  let configService: sinon.SinonStubbedInstance<ConfigService>;
  let webhookAppService: sinon.SinonStubbedInstance<WebhookAppService>;
  let controller: WebhookController;
  let githubWebhooksStub: sinon.SinonStubbedInstance<Webhooks>;
  let req: Partial<Request>;
  let res: Partial<Response>;

  beforeEach(() => {
    loggerService = sinon.createStubInstance(WinstonLoggerService);
    configService = sinon.createStubInstance(ConfigService);
    webhookAppService = sinon.createStubInstance(WebhookAppService);

    configService.getOptionalString.returns("secret");
    configService.getBoolean.returns(true);

    controller = new WebhookController(
      loggerService,
      configService,
      webhookAppService
    );

    githubWebhooksStub = { verify: sinon.stub() } as any;
    (controller as any).githubWebhooks = githubWebhooksStub;

    req = {
      headers: {
        "x-github-event": "push",
        "x-hub-signature-256": "sig",
        "x-github-delivery": "del-id"
      },
      body: Buffer.from(JSON.stringify({ foo: "bar" }))
    };

    res = {
      status: sinon.stub().returnsThis(),
      send: sinon.stub().returnsThis(),
      sendStatus: sinon.stub().returnsThis()
    };
  });

  describe("handleGithubWebhook", () => {
    it("should return 400 if githubWebhooks is not set", async () => {
      (controller as any).githubWebhooks = undefined;
      await controller.handleGithubWebhook(req as Request, res as Response);
      sinon.assert.calledWith(loggerService.error, "GitHub integration not enabled");
      sinon.assert.calledWith(res.status as sinon.SinonStub, 400);
      sinon.assert.calledWith(res.send as sinon.SinonStub, "GitHub integration not enabled");
    });

    it("should return 400 if x-github-event header is missing", async () => {
      delete req.headers?.["x-github-event"];
      await controller.handleGithubWebhook(req as Request, res as Response);
      sinon.assert.calledWith(loggerService.error, "Missing GitHub event header");
      sinon.assert.calledWith(res.status as sinon.SinonStub, 400);
      sinon.assert.calledWith(res.send as sinon.SinonStub, "Missing GitHub event header");
    });

    it("should return 400 if x-hub-signature-256 header is missing", async () => {
      delete req.headers?.["x-hub-signature-256"];
      await controller.handleGithubWebhook(req as Request, res as Response);
      sinon.assert.calledWith(loggerService.error, "Missing x-hub-signature-256 header");
      sinon.assert.calledWith(res.status as sinon.SinonStub, 400);
      sinon.assert.calledWith(res.send as sinon.SinonStub, "Missing x-hub-signature-256 header");
    });

    it("should return 400 if x-github-delivery header is missing", async () => {
      delete req.headers?.["x-github-delivery"];
      await controller.handleGithubWebhook(req as Request, res as Response);
      sinon.assert.calledWith(loggerService.error, "Missing x-github-delivery header");
      sinon.assert.calledWith(res.status as sinon.SinonStub, 400);
      sinon.assert.calledWith(res.send as sinon.SinonStub, "Missing x-github-delivery header");
    });

    it("should return 401 if githubWebhooks.verify fails", async () => {
      githubWebhooksStub.verify.resolves(false);
      await controller.handleGithubWebhook(req as Request, res as Response);
      sinon.assert.calledWith(res.status as sinon.SinonStub, 401);
      sinon.assert.calledWith(res.send as sinon.SinonStub, "Unauthorized");
    });

    it("should call webhookAppService.processGithubWebhook and return 202 on success", async () => {
      githubWebhooksStub.verify.resolves(true);
      webhookAppService.processGithubWebhook.resolves();

      await controller.handleGithubWebhook(req as Request, res as Response);

      sinon.assert.calledWith(webhookAppService.processGithubWebhook, {
        payload: { foo: "bar" },
        event: "push",
        externalId: "del-id"
      });
      sinon.assert.calledWith(res.sendStatus as sinon.SinonStub, 202);
    });

    it("should handle errors and return 400", async () => {
      githubWebhooksStub.verify.resolves(true);
      webhookAppService.processGithubWebhook.rejects(new Error("fail!"));

      await controller.handleGithubWebhook(req as Request, res as Response);

      sinon.assert.calledWith(loggerService.error, "Webhook Error:", sinon.match.instanceOf(Error));
      sinon.assert.calledWith(res.status as sinon.SinonStub, 400);
      sinon.assert.calledWith(res.send as sinon.SinonStub, sinon.match((msg: string) => msg.includes("fail!")));
    });

    it("keeps distinct database IDs from the signed JSON when admitting a pull request observation", async () => {
      const body = [
        '{"action":"opened","number":2,"installation":{"id":42},',
        '"repository":{"id":9007199254740993,"full_name":"owner/repo"},',
        '"pull_request":{"id":9007199254740995,"number":2,"title":"Review","state":"open",',
        '"base":{"repo":{"id":9007199254740993}}}}',
      ].join("");
      controller = new WebhookController(loggerService, configService, webhookAppService);
      req.body = Buffer.from(body);
      req.headers = {
        ...req.headers,
        "x-github-event": "pull_request",
        "x-hub-signature-256": "sha256=" + createHmac("sha256", "secret").update(body).digest("hex"),
      };

      await controller.handleGithubWebhook(req as Request, res as Response);

      sinon.assert.calledWith(res.sendStatus as sinon.SinonStub, 202);
      const { event, payload } = webhookAppService.processGithubWebhook.firstCall.args[0];
      const observation = githubObservation(event, payload);
      assert.equal(payload.installation.id, 42);
      assert.equal(observation?.repositoryId, "9007199254740993");
      assert.equal(observation?.payload.pullRequestId, "9007199254740995");
      payload.pull_request.base.repo.id = "9007199254740992";
      assert.equal(githubObservation(event, payload), undefined);
    });
  });
});
