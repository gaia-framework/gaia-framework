import type { Knex } from 'knex';
import type { VoiceTaskControl } from '../../../../domain/models/voice/VoiceTaskControl.js';
import type { VoiceDelegationRecord, VoiceIdentity } from '../../../../domain/models/voice/VoiceSession.js';
import { VoiceStateConflictError } from '../../../../domain/errors/VoiceStateConflictError.js';

export async function lockVoiceTask(trx: Knex.Transaction, sessionId: string, taskId: string, userId: string) {
  let query = trx('voice_task_controls').where({ sessionId, taskId, userId });

  if (!String(trx.client.config.client).includes('sqlite'))
    query = query.forUpdate();

  const row = await query.first('state');

  return row ? JSON.parse(row.state) as VoiceTaskControl : undefined;
}

export async function saveVoiceTask(trx: Knex.Transaction, task: VoiceTaskControl): Promise<void> {
  const revision = task.revision + 1;
  const changed = await trx('voice_task_controls').where({
    sessionId: task.sessionId,
    taskId: task.taskId,
    userId: task.userId,
    revision: task.revision
  }).update({ revision, state: JSON.stringify({ ...task, revision }) });

  if (!changed)
    throw new VoiceStateConflictError('task_revision');

  task.revision = revision;
}

/** Called inside the same fenced transaction that persists the task dispatch/transition. */
export async function synchronizeVoiceTask(
  trx: Knex.Transaction,
  identity: VoiceIdentity,
  record: VoiceDelegationRecord
): Promise<void> {

  const transition = record.status === 'awaiting_context' ? record.transition : undefined;

  if (!transition && record.status !== 'claimed')
    return;

  const taskId = transition?.taskId ?? record.taskId ?? record.id;
  const current = await lockVoiceTask(trx, identity.sessionId, taskId, identity.userId);
  const taskRevision = transition?.taskRevision ?? record.taskRevision ?? 1;

  if (transition) {
    if (!current || current.taskRevision !== taskRevision - 1 || current.runId !== transition.previousRunId)
      throw new VoiceStateConflictError('task_revision');

    await saveVoiceTask(trx, {
      ...current,
      taskRevision,
      hold: undefined,
      holds: [],
      state: transition.action === 'cancel' ? 'cancelled' : 'correcting',
      runId: transition.action === 'cancel' ? transition.previousRunId : record.runId,
      reconcilesRunIds: transition.reconcilesRunIds
    });
  } else if (current) {
    if (current.taskRevision !== taskRevision || current.runId !== record.runId || current.state === 'cancelled')
      throw new VoiceStateConflictError('task_revision');
    if (current.state === 'correcting')
      await saveVoiceTask(trx, { ...current, state: 'active' });
  } else {
    const task: VoiceTaskControl = {
      sessionId: identity.sessionId,
      userId: identity.userId,
      taskId,
      taskRevision,
      revision: 0,
      runId: record.runId,
      state: 'active',
      reconcilesRunIds: record.reconcilesRunIds ?? []
    };

    await trx('voice_task_controls').insert({
      sessionId: task.sessionId,
      userId: task.userId,
      taskId,
      revision: 0,
      state: JSON.stringify(task)
    });
  }
}
