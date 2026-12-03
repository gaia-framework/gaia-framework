import type { VoiceDelegationRecord, VoiceIdentity } from '../../../../domain/models/voice/VoiceSession.js';
import type { VoiceSessionRepository } from '../../../../domain/ports/repositories/voice/VoiceSessionRepository.js';
import type { RunAppService } from '../../runs/RunAppService.js';

/** Persist the interpreted intent before superseding work or requesting Run cancellation. */
export class VoiceTaskTransitionService {
  constructor(
    private readonly repository: VoiceSessionRepository,
    private readonly runs: Pick<RunAppService, 'getRun' | 'cancelRun'>
  ) {}

  async stage(
    identity: VoiceIdentity,
    record: VoiceDelegationRecord,
    previous: VoiceDelegationRecord,
    action: 'cancel' | 'correct'
  ): Promise<void> {
    record.transition = {
      action,
      previousDelegationId: previous.id,
      previousRunId: previous.runId,
      taskId: previous.taskId ?? previous.id,
      taskRevision: (previous.taskRevision ?? 1) + 1,
      reconcilesRunIds: [...new Set([...(previous.reconcilesRunIds ?? []), previous.runId])]
    };

    await this.repository.updateDelegation(identity, record);
  }

  async apply(identity: VoiceIdentity, record: VoiceDelegationRecord): Promise<'cancel' | 'correct'> {
    const transition = record.transition;

    if (!transition)
      throw new Error('A durable voice task transition is required');

    const previous = (await this.repository.delegations(identity.sessionId, identity.userId))
      .find(candidate => candidate.id === transition.previousDelegationId);

    if (!previous)
      throw new Error('The prior voice task no longer exists');

    if (previous.status !== 'superseded') {
      previous.status = 'superseded';

      await this.repository.updateDelegation(identity, previous);
    }

    const run = await this.runs.getRun(transition.previousRunId, identity.userId);

    if (run && (run.status === 'queued' || run.status === 'running'))
      await this.runs.cancelRun(run.id, identity.userId);

    record.taskId = transition.taskId;
    record.taskRevision = transition.taskRevision;

    if (transition.action === 'cancel') {
      record.runId = transition.previousRunId;
      record.runAdmitted = Boolean(run);
      record.status = 'completed';
      record.resultDelivered = true;
      record.requestReviewPending = false;
    } else {
      record.reconcilesRunIds = transition.reconcilesRunIds;
      record.reviewedContextRevision = record.contextRevision;
      record.status = 'claimed';
    }

    await this.repository.updateDelegation(identity, record);

    return transition.action;
  }
}
