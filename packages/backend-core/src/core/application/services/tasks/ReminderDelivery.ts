import type { TaskDefinitionService } from './TaskDefinitionService.js';
import type { TaskDeliveryAttemptRepository } from '../../../domain/ports/repositories/tasks/TaskDeliveryAttemptRepository.js';

/** The conversation channel records persistence to chat. It cannot attest to reading or playback. */
export class ReminderDelivery {
  constructor(
    private readonly tasks: Pick<TaskDefinitionService, 'listExecutions'>,
    private readonly attempts: Pick<TaskDeliveryAttemptRepository, 'getByExecutionAndChannel'>,
  ) {}

  async sentAt(owner: string, taskId: string, dueAt: number): Promise<string | undefined> {
    const executions = await this.tasks.listExecutions(taskId, owner);
    if (executions.length !== 1) return;
    const [run] = executions;
    if (
      run.userId !== owner ||
      run.taskDefinitionId !== taskId ||
      run.scheduledFor.getTime() !== dueAt ||
      run.executionMode !== 'message' ||
      run.status !== 'completed' ||
      !run.messageId
    )
      return;
    const receipt = await this.attempts.getByExecutionAndChannel(run.id, 'conversation');
    if (
      receipt?.taskExecutionId !== run.id ||
      receipt.channel !== 'conversation' ||
      receipt.status !== 'sent'
    )
      return;
    return receipt.completedAt?.toISOString();
  }
}
