import { expect } from "chai";
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import { UserAccessService } from "../../../../shared/application/services/authorization/UserAccessService.js";
import { Message } from "../../../domain/models/messages/Message.js";
import { TaskDeliveryAttemptRepositoryImpl } from "../../../infrastructure/persistence/repositories/tasks/TaskDeliveryAttemptRepositoryImpl.js";
import { EmailServiceImpl } from "../../../infrastructure/services/email/EmailServiceImpl.js";
import { WinstonLoggerService } from "../../../infrastructure/services/logging/WinstonLoggerService.js";
import { NoopScheduledTaskLiveDeliveryService } from "./NoopScheduledTaskLiveDeliveryService.js";
import { ScheduledTaskDeliveryRouter } from "./ScheduledTaskDeliveryRouter.js";

describe("ScheduledTaskDeliveryRouter", () => {
  let loggerService: sinon.SinonStubbedInstance<WinstonLoggerService>;
  let configService: sinon.SinonStubbedInstance<ConfigService>;
  let emailService: sinon.SinonStubbedInstance<EmailServiceImpl>;
  let taskDeliveryAttemptRepository: sinon.SinonStubbedInstance<TaskDeliveryAttemptRepositoryImpl>;
  let scheduledTaskLiveDeliveryService: sinon.SinonStubbedInstance<NoopScheduledTaskLiveDeliveryService>;
  let userAccessService: sinon.SinonStubbedInstance<UserAccessService>;
  let service: ScheduledTaskDeliveryRouter;

  const message: Message = {
    id: "message-1",
    role: "assistant",
    content: [{ type: "text", text: "eat your veggies!!!" }],
    timestamp: new Date("2026-03-25T12:00:00.000Z"),
    conversationId: "conv-1",
  };

  beforeEach(() => {
    loggerService = sinon.createStubInstance(WinstonLoggerService);
    configService = sinon.createStubInstance(ConfigService);
    emailService = sinon.createStubInstance(EmailServiceImpl);
    emailService.sendEmail.resolves();
    taskDeliveryAttemptRepository = sinon.createStubInstance(TaskDeliveryAttemptRepositoryImpl);
    taskDeliveryAttemptRepository.claim.callsFake(async (attempt, leaseToken, _now, leaseExpiresAt) => ({
      ...attempt,
      status: "claimed",
      leaseToken,
      leaseExpiresAt,
      attemptCount: 1,
    }));
    taskDeliveryAttemptRepository.beginDelivery.resolves(true);
    taskDeliveryAttemptRepository.complete.resolves(true);
    scheduledTaskLiveDeliveryService = sinon.createStubInstance(NoopScheduledTaskLiveDeliveryService);
    scheduledTaskLiveDeliveryService.deliver.resolves({ delivered: true });
    userAccessService = {
      getProfile: sinon.stub().resolves(null),
    } as unknown as sinon.SinonStubbedInstance<UserAccessService>;

    service = new ScheduledTaskDeliveryRouter(
      loggerService,
      configService,
      emailService,
      taskDeliveryAttemptRepository,
      scheduledTaskLiveDeliveryService,
      userAccessService,
    );
  });

  afterEach(() => {
    sinon.restore();
  });

  it("marks conversation delivery as sent without invoking external delivery adapters", async () => {
    await service.deliver({
      executionId: "execution-1",
      taskDefinitionId: "task-1",
      userId: "user-1",
      conversationId: "conv-1",
      message,
      channels: ["conversation"],
    });

    sinon.assert.calledOnce(taskDeliveryAttemptRepository.claim as sinon.SinonStub);
    expect((taskDeliveryAttemptRepository.complete as sinon.SinonStub).firstCall.args[2]).to.equal("sent");
    sinon.assert.notCalled(scheduledTaskLiveDeliveryService.deliver as sinon.SinonStub);
  });

  it("marks websocket delivery as skipped when live delivery cannot deliver", async () => {
    (scheduledTaskLiveDeliveryService.deliver as sinon.SinonStub).resolves({
      delivered: false,
      skippedReason: "No active websocket connection",
    });

    await service.deliver({
      executionId: "execution-1",
      taskDefinitionId: "task-1",
      userId: "user-1",
      conversationId: "conv-1",
      message,
      channels: ["websocket"],
    });

    const completion = (taskDeliveryAttemptRepository.complete as sinon.SinonStub).firstCall.args;
    expect(completion[2]).to.equal("skipped");
    expect(completion[4]).to.equal("No active websocket connection");
    expect((scheduledTaskLiveDeliveryService.deliver as sinon.SinonStub).firstCall.args[0]).to.deep.include({
      deliveryAttemptNumber: 1,
      taskDefinitionId: "task-1",
      conversationId: "conv-1",
      userId: "user-1",
    });
  });

  it("sends email for active users when email delivery is enabled", async () => {
    configService.getOptionalBoolean.withArgs("email.enabled").returns(true);
    configService.getOptionalString.withArgs("frontendBaseUrl").returns("http://localhost:3000");
    (userAccessService.getProfile as sinon.SinonStub).resolves({
      id: "user-1",
      email: "user@example.com",
      provider: "email",
      status: "active",
    });

    await service.deliver({
      executionId: "execution-1",
      taskDefinitionId: "task-1",
      userId: "user-1",
      conversationId: "conv-1",
      message,
      channels: ["email"],
    });

    sinon.assert.calledOnce(emailService.sendEmail as sinon.SinonStub);
    const [to, subject, html] = (emailService.sendEmail as sinon.SinonStub).firstCall.args;
    expect(to).to.equal("user@example.com");
    expect(subject).to.contain("Scheduled update:");
    expect(html).to.contain("/conversations/conv-1");
    sinon.assert.calledOnce(taskDeliveryAttemptRepository.beginDelivery as sinon.SinonStub);
    expect((taskDeliveryAttemptRepository.complete as sinon.SinonStub).firstCall.args[2]).to.equal("sent");
  });

  it("retries an email failure that occurs before delivery starts", async () => {
    configService.getOptionalBoolean.withArgs("email.enabled").returns(true);
    (userAccessService.getProfile as sinon.SinonStub).rejects(new Error("profile unavailable"));

    await service.deliver({
      executionId: "execution-1",
      taskDefinitionId: "task-1",
      userId: "user-1",
      conversationId: "conv-1",
      message,
      channels: ["email"],
    });

    sinon.assert.notCalled(taskDeliveryAttemptRepository.beginDelivery as sinon.SinonStub);
    sinon.assert.notCalled(emailService.sendEmail as sinon.SinonStub);
    const completion = (taskDeliveryAttemptRepository.complete as sinon.SinonStub).firstCall.args;
    expect(completion[2]).to.equal("pending");
    expect(completion[5]).to.equal("delivery_failed");
    expect(completion[6]).to.be.instanceOf(Date);
  });

  it("marks email acknowledgement unknown only after delivery starts", async () => {
    configService.getOptionalBoolean.withArgs("email.enabled").returns(true);
    (userAccessService.getProfile as sinon.SinonStub).resolves({
      id: "user-1",
      email: "user@example.com",
      provider: "email",
      status: "active",
    });
    emailService.sendEmail.rejects(new Error("connection closed"));

    await service.deliver({
      executionId: "execution-1",
      taskDefinitionId: "task-1",
      userId: "user-1",
      conversationId: "conv-1",
      message,
      channels: ["email"],
    });

    sinon.assert.calledOnce(taskDeliveryAttemptRepository.beginDelivery as sinon.SinonStub);
    const completion = (taskDeliveryAttemptRepository.complete as sinon.SinonStub).firstCall.args;
    expect(completion[2]).to.equal("outcome_unknown");
    expect(completion[5]).to.equal("delivery_acknowledgement_unknown");
    expect(completion[6]).to.be.undefined;
  });

  it("skips already-settled attempts", async () => {
    taskDeliveryAttemptRepository.claim.resolves(null);

    await service.deliver({
      executionId: "execution-1",
      taskDefinitionId: "task-1",
      userId: "user-1",
      conversationId: "conv-1",
      message,
      channels: ["conversation"],
    });

    sinon.assert.notCalled(taskDeliveryAttemptRepository.complete as sinon.SinonStub);
  });

  it("marks websocket acknowledgement unknown when dispatch throws after sending begins", async () => {
    (scheduledTaskLiveDeliveryService.deliver as sinon.SinonStub).rejects(new Error("socket boom"));

    await service.deliver({
      executionId: "execution-1",
      taskDefinitionId: "task-1",
      userId: "user-1",
      conversationId: "conv-1",
      message,
      channels: ["websocket"],
    });

    const completion = (taskDeliveryAttemptRepository.complete as sinon.SinonStub).firstCall.args;
    expect(completion[2]).to.equal("outcome_unknown");
    expect(completion[5]).to.equal("delivery_acknowledgement_unknown");
    expect(completion[6]).to.be.undefined;
  });

  it("returns an explicit pre-send bot failure to pending with bounded backoff", async () => {
    (scheduledTaskLiveDeliveryService.deliver as sinon.SinonStub).resolves({
      delivered: false,
      outcome: "retryable_failure",
      errorCode: "platform_rate_limited",
    });

    await service.deliver({
      executionId: "execution-1",
      taskDefinitionId: "task-1",
      userId: "user-1",
      conversationId: "conv-1",
      message,
      channels: ["websocket"],
    });

    const completion = (taskDeliveryAttemptRepository.complete as sinon.SinonStub).firstCall.args;
    expect(completion[2]).to.equal("pending");
    expect(completion[5]).to.equal("platform_rate_limited");
    expect(completion[6]).to.be.instanceOf(Date);
  });
});
