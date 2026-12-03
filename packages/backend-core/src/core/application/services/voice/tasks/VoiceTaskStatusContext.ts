import type { VoiceDelegationRecord, VoiceIdentity } from '../../../../domain/models/voice/VoiceSession.js';
import type { VoiceSessionRepository } from '../../../../domain/ports/repositories/voice/VoiceSessionRepository.js';
import type { VoiceTextPolicy } from '../../../../domain/ports/speech/VoiceTextPolicy.js';
import type { RunAppService } from '../../runs/RunAppService.js';

export interface VoiceTaskStatusSnapshot {
  context: string;
  settledApprovalSummary?: string;
}

/** Fresh execution facts accompany an outcome; another Run's prose is not current task authority. */
export class VoiceTaskStatusContext {
  constructor(
    private readonly repository: VoiceSessionRepository,
    private readonly runs: RunAppService,
    private readonly text: VoiceTextPolicy
  ) {}

  async build(identity: VoiceIdentity, records: VoiceDelegationRecord[]): Promise<VoiceTaskStatusSnapshot | undefined> {
    const admitted = records.filter(record => record.runAdmitted !== false && !record.tentative);

    if (admitted.length < 2)
      return undefined;

    // Prefer unresolved work, then recent completed work; keep omissions explicit.
    const ordered = [
      ...admitted.filter(record => record.status === 'dispatched').reverse(),
      ...admitted.filter(record => record.status !== 'dispatched').reverse()
    ];
    const selected = ordered.slice(0, 8);
    const reads = await Promise.allSettled(selected.map(record => this.read(identity, record)));
    const states = reads.map((result, index) => result.status === 'fulfilled' ? result.value :
      { taskId: selected[index].taskId ?? selected[index].id, runId: selected[index].runId, status: 'unavailable' });
    const instruction = 'These are current backend task states at result delivery. References to OTHER tasks in a Run result may describe historical context; they do not override these states. Keep task IDs out of speech. Do not infer the state of omitted or unavailable tasks.';
    const payload = {
      instruction,
      observedAt: Date.now(),
      currentGaiaTasks: states,
      omittedTasks: admitted.length - selected.length
    };

    // Never cut JSON or a status field to meet the provider context budget.
    while (this.text.count(JSON.stringify(payload)) > 480 && payload.currentGaiaTasks.length) {
      payload.currentGaiaTasks.pop();
      payload.omittedTasks++;
    }

    const allFinished = payload.omittedTasks === 0 && states.every(state =>
      ['completed', 'failed', 'cancelled'].includes(state.status) && 'awaitingApproval' in state
      && state.awaitingApproval === false
      && 'contextHold' in state && state.contextHold === false);

    return {
      context: JSON.stringify(payload),
      settledApprovalSummary: allFinished
        ? 'No accepted task is awaiting approval. All accepted tasks in this call are finished.' : undefined
    };
  }

  private async read(identity: VoiceIdentity, record: VoiceDelegationRecord) {
    const taskId = record.taskId ?? record.id;
    const base = {
      taskId,
      runId: record.runId,
      taskRevision: record.taskRevision ?? 1,
      request: this.text.truncate(record.requestContext?.displayName ?? '', 40)
    };
    const [run, control] = await Promise.all([
      this.runs.getRun(record.runId, identity.userId),
      this.repository.taskControl(identity.sessionId, identity.userId, taskId),
    ]);

    if (!run || run.conversationId !== identity.conversationId || run.userId !== identity.userId)
      return { ...base, status: 'unavailable' };
    if (control && (control.runId !== run.id || control.taskRevision !== base.taskRevision))
      return { ...base, status: 'superseded' };

    const terminal = ['completed', 'failed', 'cancelled'].includes(run.status);
    const recovery = terminal ? undefined : await this.runs.getRunRecovery(run.id, identity.userId);

    if (recovery && (recovery.runId !== run.id || recovery.conversationId !== identity.conversationId))
      return { ...base, status: 'unavailable' };

    const status = recovery?.status ?? run.status;

    return {
      ...base,
      status,
      awaitingApproval: ['completed', 'failed', 'cancelled'].includes(status) ? false :
        recovery ? recovery.pendingApproval?.status === 'pending' : run.statusDetail === 'waiting_for_approval',
      contextHold: !!(control?.holds?.length || control?.hold),
      controlState: control?.state
    };
  }
}
