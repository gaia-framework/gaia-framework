import { randomUUID } from 'node:crypto';
import { inject, injectable } from 'inversify';
import CoreTypes from '../../../../infrastructure/di/types.js';
import type { RunExecutionSnapshotRepository } from '../../../../domain/ports/repositories/runs/RunExecutionSnapshotRepository.js';
import type { VoiceToolOperationRepository } from '../../../../domain/ports/repositories/voice/VoiceToolOperationRepository.js';
import type { VoiceToolOperationService } from '../../../../domain/ports/services/runs/VoiceToolOperationService.js';
import { classifyStoredAIExecutionFailure } from '../../../../domain/errors/AIExecutionFailure.js';

@injectable()
export class VoiceToolOperationServiceImpl implements VoiceToolOperationService {
  constructor(
    @inject(CoreTypes.RunExecutionSnapshotRepository) private readonly snapshots: RunExecutionSnapshotRepository,
    @inject(CoreTypes.VoiceToolOperationRepository) private readonly operations: VoiceToolOperationRepository
  ) { }

  async begin(input: {
    runId: string;
    userId: string;
    functionName: string;
    providerCallId?: string
  }): Promise<string | undefined> {
    const snapshot = await this.snapshots.getByRunId(input.runId);
    const voice = snapshot?.input.voice;

    if (!voice)
      return undefined;
    if (snapshot.input.userId !== input.userId || !input.providerCallId)
      throw this.recoveryRequired();

    for (const priorRunId of voice.reconcilesRunIds ?? []) {
      const prior = await this.operations.list(priorRunId, input.userId);

      if (prior.some(operation => operation.state === 'started' || operation.state === 'uncertain'))
        throw this.recoveryRequired();
    }

    const id = randomUUID();
    const operation = {
      id,
      ...input,
      providerCallId: input.providerCallId,
      sessionId: voice.sessionId,
      taskId: voice.taskId,
      taskRevision: voice.taskRevision ?? 1,
      state: 'started' as const
    };
    const proposal = snapshot.input.firstToolProposal;
    const claimed = proposal && input.providerCallId === 'call_' + proposal.runId
      ? await this.operations.claim(operation, proposal) : await this.operations.claim(operation);

    if (!claimed)
      throw this.recoveryRequired();

    return id;
  }

  finish(id: string, state: 'completed' | 'uncertain' | 'not_executed'): Promise<void> {
    return this.operations.finish(id, state);
  }

  private recoveryRequired() {
    return classifyStoredAIExecutionFailure('voice_operation_recovery_required');
  }
}
