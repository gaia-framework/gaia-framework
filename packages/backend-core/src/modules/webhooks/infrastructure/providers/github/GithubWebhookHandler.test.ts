import { expect } from "chai";
import sinon from "sinon";
import { GithubWebhookHandler } from "./GithubWebhookHandler.js";
import { GithubWebhookService } from "./GithubWebhookService.js";

describe("GithubWebhookHandler", () => {
  let svc: sinon.SinonStubbedInstance<GithubWebhookService>;
  let handler: GithubWebhookHandler;

  beforeEach(() => {
    svc = sinon.createStubInstance(GithubWebhookService);
    handler = new GithubWebhookHandler(svc as unknown as GithubWebhookService);
  });

  describe("handle", () => {
    it("should call svc.handleEvent with event and payload", async () => {
      svc.handleEvent.resolves();
      const event = "installation";
      const payload = { action: "deleted" };
      await handler.handle(event, payload);
      sinon.assert.calledWith(svc.handleEvent, event, payload);
    });

    it("should resolve to undefined (Promise<void>)", async () => {
      svc.handleEvent.resolves();
      const result = await handler.handle("event", { foo: "bar" });
      expect(result).to.be.undefined;
    });
  });
});