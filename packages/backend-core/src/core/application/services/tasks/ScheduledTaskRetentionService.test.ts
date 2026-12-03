import { expect } from "chai";
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import { TaskDeliveryAttemptRepositoryImpl } from "../../../infrastructure/persistence/repositories/tasks/TaskDeliveryAttemptRepositoryImpl.js";
import { TaskExecutionRepositoryImpl } from "../../../infrastructure/persistence/repositories/tasks/TaskExecutionRepositoryImpl.js";
import { TaskProcessingLeaseRepositoryImpl } from "../../../infrastructure/persistence/repositories/tasks/TaskProcessingLeaseRepositoryImpl.js";
import { WinstonLoggerService } from "../../../infrastructure/services/logging/WinstonLoggerService.js";
import { TaskScheduleService } from "./TaskScheduleService.js";
import { ScheduledTaskRetentionService } from "./ScheduledTaskRetentionService.js";

describe("ScheduledTaskRetentionService", () => {
  let configService: sinon.SinonStubbedInstance<ConfigService>;
  let loggerService: sinon.SinonStubbedInstance<WinstonLoggerService>;
  let taskProcessingLeaseRepository: sinon.SinonStubbedInstance<TaskProcessingLeaseRepositoryImpl>;
  let taskExecutionRepository: sinon.SinonStubbedInstance<TaskExecutionRepositoryImpl>;
  let taskDeliveryAttemptRepository: sinon.SinonStubbedInstance<TaskDeliveryAttemptRepositoryImpl>;
  let taskScheduleService: sinon.SinonStubbedInstance<TaskScheduleService>;

  beforeEach(() => {
    configService = sinon.createStubInstance(ConfigService);
    loggerService = sinon.createStubInstance(WinstonLoggerService);
    taskProcessingLeaseRepository = sinon.createStubInstance(TaskProcessingLeaseRepositoryImpl);
    taskExecutionRepository = sinon.createStubInstance(TaskExecutionRepositoryImpl);
    taskDeliveryAttemptRepository = sinon.createStubInstance(TaskDeliveryAttemptRepositoryImpl);
    taskScheduleService = sinon.createStubInstance(TaskScheduleService);
    taskScheduleService.resolveRetentionBatchSize.returns(2);
    taskScheduleService.resolveRetentionMaxBatches.returns(10);
  });

  afterEach(() => {
    sinon.restore();
  });

  it("aggregates retention deletions across batches until all repositories fall below the batch size", async () => {
    configService.getOptionalNumber.callsFake(configPath => {
      const path = typeof configPath === 'string' ? configPath : configPath.join('.');

      const values: Record<string, number | undefined> = {
        "maintenance.tasks.scheduledTasks.retention.leasesMaxAgeMs": 10,
        "maintenance.tasks.scheduledTasks.retention.executionsMaxAgeMs": 20,
        "maintenance.tasks.scheduledTasks.retention.deliveryAttemptsMaxAgeMs": 30,
      };

      return values[path];
    });

    (taskProcessingLeaseRepository.deleteExpiredLeasesOlderThan as sinon.SinonStub)
      .onFirstCall().resolves(2)
      .onSecondCall().resolves(1);
    (taskExecutionRepository.deleteTerminalExecutionsOlderThan as sinon.SinonStub)
      .onFirstCall().resolves(2)
      .onSecondCall().resolves(0);
    (taskDeliveryAttemptRepository.deleteTerminalAttemptsOlderThan as sinon.SinonStub)
      .onFirstCall().resolves(2)
      .onSecondCall().resolves(1);

    const service = new ScheduledTaskRetentionService(
      configService,
      loggerService,
      taskProcessingLeaseRepository,
      taskExecutionRepository,
      taskDeliveryAttemptRepository,
      taskScheduleService,
    );

    const result = await service.prune(new Date("2026-03-25T12:00:00.000Z"));

    expect(result).to.deep.equal({
      deletedLeases: 3,
      deletedExecutions: 2,
      deletedDeliveryAttempts: 3,
    });
    sinon.assert.calledTwice(taskProcessingLeaseRepository.deleteExpiredLeasesOlderThan as sinon.SinonStub);
    sinon.assert.calledTwice(taskExecutionRepository.deleteTerminalExecutionsOlderThan as sinon.SinonStub);
    sinon.assert.calledTwice(taskDeliveryAttemptRepository.deleteTerminalAttemptsOlderThan as sinon.SinonStub);
    sinon.assert.calledOnce(loggerService.debug as sinon.SinonStub);
  });

  it("uses execution retention age as the default delivery-attempt age when no explicit value is configured", async () => {
    configService.getOptionalNumber.callsFake(configPath => {
      const path = typeof configPath === 'string' ? configPath : configPath.join('.');

      const values: Record<string, number | undefined> = {
        "maintenance.tasks.scheduledTasks.retention.executionsMaxAgeMs": 5_000,
      };

      return values[path];
    });
    (taskProcessingLeaseRepository.deleteExpiredLeasesOlderThan as sinon.SinonStub).resolves(0);
    (taskExecutionRepository.deleteTerminalExecutionsOlderThan as sinon.SinonStub).resolves(0);
    (taskDeliveryAttemptRepository.deleteTerminalAttemptsOlderThan as sinon.SinonStub).resolves(0);

    const service = new ScheduledTaskRetentionService(
      configService,
      loggerService,
      taskProcessingLeaseRepository,
      taskExecutionRepository,
      taskDeliveryAttemptRepository,
      taskScheduleService,
    );

    const now = new Date("2026-03-25T12:00:00.000Z");
    await service.prune(now);

    const deliveryCutoff = (taskDeliveryAttemptRepository.deleteTerminalAttemptsOlderThan as sinon.SinonStub).firstCall.args[0] as Date;
    expect(deliveryCutoff.toISOString()).to.equal("2026-03-25T11:59:55.000Z");
  });
});