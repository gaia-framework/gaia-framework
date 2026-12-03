import { expect } from "chai";
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import { RunEventRepository } from "../../../domain/ports/repositories/runs/RunEventRepository.js";
import { RunExecutionSnapshotRepository } from "../../../domain/ports/repositories/runs/RunExecutionSnapshotRepository.js";
import { RunProcessingLeaseRepository } from "../../../domain/ports/repositories/runs/RunProcessingLeaseRepository.js";
import { RunRecoveryProjectionRepository } from "../../../domain/ports/repositories/runs/RunRecoveryProjectionRepository.js";
import { RunRepository } from "../../../domain/ports/repositories/runs/RunRepository.js";
import { ToolInvocationRepository } from "../../../domain/ports/repositories/tools/ToolInvocationRepository.js";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import { RunRetentionServiceImpl } from "./RunRetentionServiceImpl.js";

describe("RunRetentionServiceImpl", () => {
  let configService: sinon.SinonStubbedInstance<ConfigService>;
  let loggerService: sinon.SinonStubbedInstance<LoggerService>;
  let runRepository: sinon.SinonStubbedInstance<RunRepository>;
  let runEventRepository: sinon.SinonStubbedInstance<RunEventRepository>;
  let runExecutionSnapshotRepository: sinon.SinonStubbedInstance<RunExecutionSnapshotRepository>;
  let runRecoveryProjectionRepository: sinon.SinonStubbedInstance<RunRecoveryProjectionRepository>;
  let runProcessingLeaseRepository: sinon.SinonStubbedInstance<RunProcessingLeaseRepository>;
  let toolInvocationRepository: sinon.SinonStubbedInstance<ToolInvocationRepository>;

  beforeEach(() => {
    configService = sinon.createStubInstance(ConfigService);
    loggerService = {
      info: sinon.stub(),
      warn: sinon.stub(),
      error: sinon.stub(),
      debug: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<LoggerService>;
    runRepository = {
      save: sinon.stub(),
      getById: sinon.stub(),
      update: sinon.stub(),
      listByConversation: sinon.stub(),
      deleteTerminalRunsOlderThan: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<RunRepository>;
    runEventRepository = {
      append: sinon.stub(),
      list: sinon.stub(),
      deleteTerminalRunEventsOlderThan: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<RunEventRepository>;
    runExecutionSnapshotRepository = {
      save: sinon.stub(),
      getByRunId: sinon.stub(),
      listRecoverableRuns: sinon.stub(),
      deleteTerminalSnapshotsOlderThan: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<RunExecutionSnapshotRepository>;
    runRecoveryProjectionRepository = {
      getByRunId: sinon.stub(),
      saveIfSequenceAdvances: sinon.stub(),
      saveIfSequenceIsCurrentOrNewer: sinon.stub(),
      deleteTerminalProjectionsOlderThan: sinon.stub().resolves(0),
    } as unknown as sinon.SinonStubbedInstance<RunRecoveryProjectionRepository>;
    runProcessingLeaseRepository = {
      tryAcquire: sinon.stub(),
      renew: sinon.stub(),
      release: sinon.stub(),
      deleteExpiredLeasesOlderThan: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<RunProcessingLeaseRepository>;
    toolInvocationRepository = {
      upsert: sinon.stub(),
      getById: sinon.stub(),
      pruneProviderRefsForTerminalRuns: sinon.stub().resolves(0),
    } as unknown as sinon.SinonStubbedInstance<ToolInvocationRepository>;
  });

  it("prunes runs data in the expected order and skips run deletion when disabled", async () => {
    configService.getOptionalBoolean.withArgs(
      "maintenance.tasks.runs.retention.enabled",
    ).returns(true);
    configService.getOptionalNumber.callsFake(configPath => {
      const path = typeof configPath === 'string' ? configPath : configPath.join('.');

      const values: Record<string, number | undefined> = {
        "maintenance.tasks.runs.retention.batchSize": 2,
        "maintenance.tasks.runs.retention.maxBatchesPerRun": 10,
        "maintenance.tasks.runs.retention.leasesMaxAgeMs": 86_400_000,
        "maintenance.tasks.runs.retention.snapshotsMaxAgeMs": 604_800_000,
        "maintenance.tasks.runs.retention.recoveryProjectionsMaxAgeMs": 86_400_000,
        "maintenance.tasks.runs.retention.toolInvocationProviderRefsMaxAgeMs": 604_800_000,
        "maintenance.tasks.runs.retention.eventsMaxAgeMs": 2_592_000_000,
      };

      return values[path];
    });

    (runProcessingLeaseRepository.deleteExpiredLeasesOlderThan as sinon.SinonStub)
      .onFirstCall().resolves(2)
      .onSecondCall().resolves(1);
    (runExecutionSnapshotRepository.deleteTerminalSnapshotsOlderThan as sinon.SinonStub)
      .resolves(1);
    (runEventRepository.deleteTerminalRunEventsOlderThan as sinon.SinonStub)
      .resolves(0);

    const service = new RunRetentionServiceImpl(
      configService,
      loggerService,
      runRepository,
      runEventRepository,
      runExecutionSnapshotRepository,
      runRecoveryProjectionRepository,
      runProcessingLeaseRepository,
      toolInvocationRepository,
    );

    const result = await service.prune(new Date("2026-03-25T12:00:00Z"));

    expect(result).to.deep.equal({
      deletedLeases: 3,
      deletedSnapshots: 1,
      deletedRecoveryProjections: 0,
      prunedToolInvocationProviderRefs: 0,
      deletedEvents: 0,
      deletedRuns: 0,
    });
    sinon.assert.callOrder(
      runProcessingLeaseRepository.deleteExpiredLeasesOlderThan as sinon.SinonStub,
      runExecutionSnapshotRepository.deleteTerminalSnapshotsOlderThan as sinon.SinonStub,
      runRecoveryProjectionRepository.deleteTerminalProjectionsOlderThan as sinon.SinonStub,
      toolInvocationRepository.pruneProviderRefsForTerminalRuns as sinon.SinonStub,
      runEventRepository.deleteTerminalRunEventsOlderThan as sinon.SinonStub,
    );
    sinon.assert.notCalled(runRepository.deleteTerminalRunsOlderThan as sinon.SinonStub);
  });

  it("prunes terminal runs when a run retention window is configured", async () => {
    configService.getOptionalBoolean.withArgs(
      "maintenance.tasks.runs.retention.enabled",
    ).returns(true);
    configService.getOptionalNumber.callsFake(configPath => {
      const path = typeof configPath === 'string' ? configPath : configPath.join('.');

      const values: Record<string, number | undefined> = {
        "maintenance.tasks.runs.retention.batchSize": 500,
        "maintenance.tasks.runs.retention.maxBatchesPerRun": 10,
        "maintenance.tasks.runs.retention.leasesMaxAgeMs": 86_400_000,
        "maintenance.tasks.runs.retention.snapshotsMaxAgeMs": 604_800_000,
        "maintenance.tasks.runs.retention.recoveryProjectionsMaxAgeMs": 86_400_000,
        "maintenance.tasks.runs.retention.toolInvocationProviderRefsMaxAgeMs": 604_800_000,
        "maintenance.tasks.runs.retention.eventsMaxAgeMs": 2_592_000_000,
        "maintenance.tasks.runs.retention.runsMaxAgeMs": 15_552_000_000,
      };

      return values[path];
    });

    (runProcessingLeaseRepository.deleteExpiredLeasesOlderThan as sinon.SinonStub).resolves(0);
    (runExecutionSnapshotRepository.deleteTerminalSnapshotsOlderThan as sinon.SinonStub).resolves(0);
    (runEventRepository.deleteTerminalRunEventsOlderThan as sinon.SinonStub).resolves(0);
    (runRepository.deleteTerminalRunsOlderThan as sinon.SinonStub).resolves(4);

    const service = new RunRetentionServiceImpl(
      configService,
      loggerService,
      runRepository,
      runEventRepository,
      runExecutionSnapshotRepository,
      runRecoveryProjectionRepository,
      runProcessingLeaseRepository,
      toolInvocationRepository,
    );

    const result = await service.prune(new Date("2026-03-25T12:00:00Z"));

    expect(result.deletedRuns).to.equal(4);
    sinon.assert.calledOnce(runRepository.deleteTerminalRunsOlderThan as sinon.SinonStub);
  });
});