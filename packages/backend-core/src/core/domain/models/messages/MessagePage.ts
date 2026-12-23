import type { Message } from './Message.js';

export interface PageQuery {
  limit: number;
  before?: string;
  after?: string;
  aroundMessageId?: string;
  sourceConversationId?: string;
  answerMessageId?: string;
  includeIntermediate?: 'true' | 'false';
}

export interface MessagePage<T = Message> {
  messages: T[];
  olderCursor: string | null;
  newerCursor: string | null;
  latestMessageSequence: number | null;
  atLatest: boolean;
}
