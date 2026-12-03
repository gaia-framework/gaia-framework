import type { VoiceToolOperationRepository } from '../../../../domain/ports/repositories/voice/VoiceToolOperationRepository.js';
import { inject, injectable, optional } from 'inversify';
import CoreTypes from '../../../../infrastructure/di/types.js';
import type { VoiceRunGuard } from '../../../../domain/ports/services/runs/VoiceRunGuard.js';
import type { VoiceSessionRepository } from '../../../../domain/ports/repositories/voice/VoiceSessionRepository.js';
import type { RunExecutionSnapshotRepository } from '../../../../domain/ports/repositories/runs/RunExecutionSnapshotRepository.js';
import { AppError } from '../../../../../shared/types/errorTypes.js';
import { VoiceContextSuspended } from '../../../../domain/errors/VoiceContextSuspended.js';

@injectable()
export class VoiceRunGuardImpl implements VoiceRunGuard {
  constructor(
    @inject(CoreTypes.RunExecutionSnapshotRepository) private readonly snapshots: RunExecutionSnapshotRepository,
    @inject(CoreTypes.VoiceSessionRepository) private readonly sessions: VoiceSessionRepository,
    @inject(CoreTypes.VoiceToolOperationRepository) @optional() private readonly operations?: VoiceToolOperationRepository
  ) { }

  async assertProposalCurrent(...args: Parameters<VoiceToolOperationRepository['assertProposalCurrent']>): Promise<void> {
    if (!this.operations) throw new Error('Voice proposal source validation is unavailable');
    await this.operations.assertProposalCurrent(...args);
  }

  async assertCurrent(
    runId: string,
    userId: string,
    options: {
      wait?: boolean;
      signal?: AbortSignal;
      afterAdmission?: boolean;
      recordingApproval?: boolean
    } = {}
  ): Promise<void> {
    const snapshot = await this.snapshots.getByRunId(runId);

    if (!snapshot?.input.voice)
      return;

    const voice = snapshot.input.voice;

    options.signal?.throwIfAborted();

    if (options.afterAdmission)
      return;

    const task = await this.sessions.taskControl(voice.sessionId, userId, voice.taskId);

    if (!task || task.runId !== runId || task.taskRevision !== (voice.taskRevision ?? 1) || task.state !== 'active')
      throw new AppError(409, 'The voice task has changed. These arguments are no longer current.', { code: 'voice_task_superseded' });
    if (task.hold && !options.recordingApproval)
      throw new VoiceContextSuspended(task.taskId, task.hold.id, task.hold.question);

    return;
  }
}
