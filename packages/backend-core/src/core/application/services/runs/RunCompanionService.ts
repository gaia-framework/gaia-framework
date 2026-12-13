import { inject, injectable } from 'inversify';
import CoreTypes from '../../../infrastructure/di/types.js';
import { AppError } from '../../../../shared/types/errorTypes.js';
import type { Run } from '../../../domain/models/runs/Run.js';
import type { Activity, Direction, DirectionRequest } from '../../../domain/models/voice/CompanionDirection.js';
import type { RunRepository } from '../../../domain/ports/repositories/runs/RunRepository.js';
import type { ConversationRepository } from '../../../domain/ports/repositories/conversations/ConversationRepository.js';
import type { MessageRepository } from '../../../domain/ports/repositories/conversations/MessageRepository.js';
import { containsSensitiveConversationRecallText } from '../../../domain/services/conversation-recall/ConversationRecallPolicy.js';
import { CompanionDecisions } from '../voice/companion/CompanionDecisions.js';

export type RunCompanionRequest = Pick<DirectionRequest, 'style' | 'previous' | 'recent'> & (
  | { dialogue: true; personalize?: boolean; activity?: never }
  | { activity: Activity; dialogue?: never; personalize?: never }
);

function checkActivity(run: Run, activity: Activity) {
  const finished = run.status !== 'queued' && run.status !== 'running';
  const finalCue = activity === 'completed' || activity === 'failed' || activity === 'cancelled';
  if ((finished || finalCue) && run.status !== activity)
    throw new AppError(409, 'The activity no longer matches this Run.');
}

/** These requests direct the character only. They cannot change a Run or grant approval. */
@injectable()
export class RunCompanionService {
  constructor(
    @inject(CoreTypes.RunRepository) private readonly runs: Pick<RunRepository, 'getById'>,
    @inject(CoreTypes.ConversationRepository) private readonly conversations: Pick<ConversationRepository, 'getConversation'>,
    @inject(CoreTypes.MessageRepository) private readonly messages: Pick<MessageRepository, 'getMessage'>,
    @inject(CompanionDecisions) private readonly decisions: CompanionDecisions,
  ) {}

  async decide(runId: string, userId: string, input: RunCompanionRequest, signal: AbortSignal): Promise<Direction> {
    const run = await this.runs.getById(runId);
    if (!run || run.id !== runId || run.userId !== userId) throw new AppError(404, 'Run not found.');
    const room = await this.conversations.getConversation({ id: run.conversationId, userId });
    if (!room || room.id !== run.conversationId || room.userId !== userId) throw new AppError(404, 'Run not found.');
    signal.throwIfAborted();
    const { previous, style, recent } = input;
    const context: DirectionRequest = { previous, style, recent, lines: [], surface: 'chat' };
    if (input.dialogue) {
      if (room.purpose === 'subagent' || (room.projectId ?? null) !== (run.projectId ?? null))
        throw new AppError(409, 'This Run has no eligible chat message.');
      context.runScope = { projectId: run.projectId ?? null, fresh: !!room.fresh };
      context.lines = [{ speaker: 'user', text: await this.triggerText(run) }];
      context.personalize = input.personalize;
    } else {
      checkActivity(run, input.activity);
      context.activity = input.activity;
    }
    return this.decisions.decide(context, signal, userId, run.conversationId);
  }

  private async triggerText(run: Run): Promise<string> {
    const unavailable = new AppError(409, 'This Run has no eligible chat message.');
    if (run.parentRunId || run.subagentId || (run.origin && run.origin !== 'interactive')) throw unavailable;
    const message = await this.messages.getMessage(run.triggerMessageId);
    if (!message || message.id !== run.triggerMessageId || message.conversationId !== run.conversationId
        || message.role !== 'user' || message.voice || message.realtime) throw unavailable;

    // Ignore media, reasoning, tool invocations, prompt configuration and prior messages.
    const text = message.content.flatMap(item => item.type === 'text' ? [item.text] : []).join('\n').trim();
    if (!text || containsSensitiveConversationRecallText(text)) throw unavailable;
    return text.slice(-480).replace(/^[\uDC00-\uDFFF]/, '');
  }
}
