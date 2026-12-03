import sinon from "sinon";
import { LoggerService } from "../../../../../core/domain/ports/services/LoggerService.js";
import { WebhookJobProcessor } from "./WebhookJobProcessor.js";
import { WebhookProviderHandler } from "../../types.js";
import { WinstonLoggerService } from "../../../../../core/infrastructure/services/logging/WinstonLoggerService.js";

describe("WebhookJobProcessor", () => {
  let logger: sinon.SinonStubbedInstance<LoggerService>;
  let githubHandler: sinon.SinonStubbedInstance<WebhookProviderHandler>;
  let secondaryHandler: sinon.SinonStubbedInstance<WebhookProviderHandler>;
  let processor: WebhookJobProcessor;

  beforeEach(() => {
    logger = sinon.createStubInstance(WinstonLoggerService);

    githubHandler = {
      provider: "github",
      handle: sinon.stub().resolves()
    } as unknown as sinon.SinonStubbedInstance<WebhookProviderHandler>;

    secondaryHandler = {
      provider: "secondary",
      handle: sinon.stub().resolves()
    } as unknown as sinon.SinonStubbedInstance<WebhookProviderHandler>;

    processor = new WebhookJobProcessor(
      logger,
      [githubHandler, secondaryHandler]
    );
  });

  it("should call the correct handler for the provider", async () => {
    const job = {
      provider: "github",
      event: "push",
      payload: { foo: "bar" }
    };
    await processor.process("job1", job);
    sinon.assert.calledWith(githubHandler.handle, "push", { foo: "bar" });
    sinon.assert.notCalled(secondaryHandler.handle);
    sinon.assert.calledWith(
      logger.info,
      "Processing webhook job: job1 provider=github event=push"
    );
  });

  it("should be case-insensitive for provider", async () => {
    const job = {
      provider: "GITHUB",
      event: "push",
      payload: { foo: "bar" }
    };
    await processor.process("job2", job);
    sinon.assert.calledOnce(githubHandler.handle);
  });

  it("should warn if no handler is registered for provider", async () => {
    const job = {
      provider: "unknown",
      event: "evt",
      payload: {}
    };
    await processor.process("job3", job);
    sinon.assert.calledWith(
      logger.warn,
      "No webhook handler registered for provider: unknown"
    );
  });
});
