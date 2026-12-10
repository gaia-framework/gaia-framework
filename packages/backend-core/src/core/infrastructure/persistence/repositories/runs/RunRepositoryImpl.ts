import type { Message } from '../../../../domain/models/messages/Message.js';
import { inject, injectable } from "inversify";
import { RunRepository, type RunDispatchStateUpdate } from "../../../../domain/ports/repositories/runs/RunRepository.js";
import { Run } from "../../../../domain/models/runs/Run.js";
import { RunDao } from "../../dao/RunDao.js";
import CoreTypes from "../../../di/types.js";
import type { RunExecutionAuthority } from '../../../../domain/models/runs/RunExecutionSettings.js';

@injectable()
export class RunRepositoryImpl implements RunRepository {
  readonly getRunState?: RunRepository['getRunState'];

  readonly saveWithVoiceProposal?: RunRepository['saveWithVoiceProposal'];

  constructor(
    @inject(CoreTypes.RunDao) private readonly runDao: RunDao
  ) {
    this.getRunState = runDao.getRunState?.bind(runDao);
    this.saveWithVoiceProposal = runDao.saveWithVoiceProposal?.bind(runDao);
  }

  save(run: Run) { return this.runDao.save(run); }

  saveWithTrigger(run: Run, trigger: Message, captureOwnerTurn?: true): Promise<Message> {
    return captureOwnerTurn ? this.runDao.saveWithTrigger(run, trigger, true) : this.runDao.saveWithTrigger(run, trigger);
  }

  getById(runId: string) { return this.runDao.getById(runId); }
  update(run: Run, authority?: RunExecutionAuthority) {
    return authority ? this.runDao.update(run, authority) : this.runDao.update(run);
  }
  async recordDispatchState(runId: string, update: RunDispatchStateUpdate): Promise<boolean> {
    return this.runDao.recordDispatchState?.(runId, update) ?? false;
  }
  async resumeInterruptedRun(runId: string, userId: string, expectedUpdatedAt: Date) {
    if (!this.runDao.resumeInterruptedRun) return null;

    return this.runDao.resumeInterruptedRun(runId, userId, expectedUpdatedAt);
  }
  listByConversation(conversationId: string, limit?: number, hasSubagents?: boolean, activeOnly = false) {
    return this.runDao.listByConversation(conversationId, limit, hasSubagents, activeOnly);
  }
  listStaleInterruptedInMemoryRuns(query: Parameters<RunDao["listStaleInterruptedInMemoryRuns"]>[0]) {
    return this.runDao.listStaleInterruptedInMemoryRuns(query);
  }
  failStaleInterruptedInMemoryRun(runId: string, updatedBefore: Date, errorMessage: string, failedAt: Date) {
    return this.runDao.failStaleInterruptedInMemoryRun(runId, updatedBefore, errorMessage, failedAt);
  }
  deleteTerminalRunsOlderThan(cutoff: Date, limit: number) {
    return this.runDao.deleteTerminalRunsOlderThan(cutoff, limit);
  }
}
