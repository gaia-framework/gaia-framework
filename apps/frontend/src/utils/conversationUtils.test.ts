import { describe, expect, it } from 'vitest';
import { sortConversationsByActivity } from './conversationUtils';

describe('conversationUtils', () => {
  it('sorts conversations by last activity before creation time', () => {
    const sorted = sortConversationsByActivity([
      {
        id: 'conversation-older',
        title: 'Older',
        userId: 'user-1',
        model: 'openai/gpt-5.5',
        createdAt: new Date('2026-04-12T08:00:00.000Z'),
        lastActivityAt: new Date('2026-04-12T09:00:00.000Z'),
      },
      {
        id: 'conversation-newer',
        title: 'Newer',
        userId: 'user-1',
        model: 'openai/gpt-5.5',
        createdAt: new Date('2026-04-12T07:00:00.000Z'),
        lastActivityAt: new Date('2026-04-12T10:00:00.000Z'),
      },
    ] as any);

    expect(sorted.map((conversation) => conversation.id)).toEqual([
      'conversation-newer',
      'conversation-older',
    ]);
  });

  it('falls back to createdAt when no last activity exists', () => {
    const sorted = sortConversationsByActivity([
      {
        id: 'conversation-1',
        title: 'Conversation 1',
        userId: 'user-1',
        model: 'openai/gpt-5.5',
        createdAt: new Date('2026-04-12T08:00:00.000Z'),
      },
      {
        id: 'conversation-2',
        title: 'Conversation 2',
        userId: 'user-1',
        model: 'openai/gpt-5.5',
        createdAt: new Date('2026-04-12T09:00:00.000Z'),
      },
    ] as any);

    expect(sorted.map((conversation) => conversation.id)).toEqual([
      'conversation-2',
      'conversation-1',
    ]);
  });
});