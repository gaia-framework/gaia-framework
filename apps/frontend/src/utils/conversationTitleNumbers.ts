import type { Conversation } from '@gaia-framework/browser-sdk';

// Assign labels before filtering or grouping. Moving a chat must not change its number.
export function conversationTitleNumbers(conversations: readonly Pick<Conversation, 'id' | 'title' | 'createdAt'>[]) {
  const groups = new Map<string, { id: string; created: number }[]>();
  for (const chat of conversations) {
    if (!chat.id) continue;
    const name = (chat.title ?? '').trim().toLowerCase();
    const group = groups.get(name) ?? [];
    const timestamp = chat.createdAt ? new Date(chat.createdAt).getTime() : Number.NaN;
    group.push({ id: chat.id, created: Number.isFinite(timestamp) ? timestamp : -Infinity });
    groups.set(name, group);
  }

  const numbers = new Map<string, number>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    group.sort((a, b) => a.created - b.created || a.id.localeCompare(b.id));
    group.forEach(({ id }, index) => numbers.set(id, index + 1));
  }
  return numbers;
}
