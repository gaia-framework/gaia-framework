import type { Knex } from 'knex';
import type { Run } from '../../../../domain/models/runs/Run.js';
import { AppError } from '../../../../../shared/types/errorTypes.js';

export async function assertRunProjectAssignment(transaction: Knex.Transaction, run: Run): Promise<void> {
  if (run.projectId === undefined) return;

  const conversation = await transaction('conversations')
    .where({ id: run.conversationId, userId: run.userId })
    .forUpdate()
    .first();

  if (!conversation || (conversation.projectId ?? null) !== run.projectId) {
    throw new AppError(409, 'Conversation moved to another project. Reload before sending again.');
  }
}
