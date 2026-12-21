import type { Message } from '../../../models/messages/Message.js';

export interface InteractiveAnswerScope {
  userId: string;
  conversationId: string;
  messageId: string;
  invocationId: string;
}

export interface InteractiveAnswerState {
  revision: number;
  values: Record<string, string>;
}

export interface InteractiveStateRepository {
  /** Returns only an assistant message in a conversation owned by this account. */
  load(scope: InteractiveAnswerScope): Promise<{
    content: Message['content'];
    state: InteractiveAnswerState;
  } | undefined>;

  /** Replace the selections iff the expected revision still matches. */
  replace(scope: InteractiveAnswerScope, expected: InteractiveAnswerState): Promise<boolean>;
}
