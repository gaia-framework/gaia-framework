import { inject, injectable } from 'inversify';
import type { ToolInvocation, ToolInvocationUpsertInput } from '../../../../domain/models/tools/ToolInvocation.js';
import { ToolInvocationRepository } from '../../../../domain/ports/repositories/tools/ToolInvocationRepository.js';
import { ToolInvocationDao } from '../../dao/ToolInvocationDao.js';
import CoreTypes from '../../../di/types.js';

@injectable()
export class ToolInvocationRepositoryImpl implements ToolInvocationRepository {
  constructor(
    @inject(CoreTypes.ToolInvocationDao)
    private readonly toolInvocationDao: ToolInvocationDao,
  ) {}

  upsert(invocation: ToolInvocationUpsertInput): Promise<ToolInvocation> {
    return this.toolInvocationDao.upsert(invocation);
  }

  updateStatus(runId: string, id: string, status: ToolInvocation['status']): Promise<ToolInvocation> {
    return this.toolInvocationDao.updateStatus(runId, id, status);
  }

  getById(id: string): Promise<ToolInvocation | null> {
    return this.toolInvocationDao.getById(id);
  }

  getByRunId(runId: string): Promise<ToolInvocation[]> {
    return this.toolInvocationDao.getByRunId(runId);
  }

  linkToMessageByRunId(runId: string, messageId: string): Promise<number> {
    return this.toolInvocationDao.linkToMessageByRunId(runId, messageId);
  }

  getCompletedResults(conversationId: string, runIds: string[], functionNames: string[]): Promise<ToolInvocation[]> {
    return this.toolInvocationDao.getCompletedResults(conversationId, runIds, functionNames);
  }

  pruneProviderRefsForTerminalRuns(cutoff: Date, limit: number): Promise<number> {
    return this.toolInvocationDao.pruneProviderRefsForTerminalRuns(cutoff, limit);
  }
}
