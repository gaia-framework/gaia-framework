import { describe, expect, it } from 'vitest';
import { conversationSourceAccess } from './conversationSourceAccess';

const citations = ['fresh', 'deleted', 'other'].map(conversationId => ({
  conversationId, messageId: 'message', title: conversationId,
}));
const rows = [{ role: 'assistant', content: [], conversationSources: citations }];

describe('Cached conversation citations', () => {
  it('does not treat partial or pending conversation lists as deletions', () => {
    expect(conversationSourceAccess().visibleMessages(rows)).toBe(rows);
    const access = conversationSourceAccess([{ id: 'fresh', fresh: true }], new Set(['deleted']));
    expect(access.visibleMessages(rows)[0].conversationSources).toEqual([citations[2]]);
    expect(access.allows('other')).toBe(true);
    expect(access.allows('fresh')).toBe(false);
    expect(access.allows('deleted')).toBe(false);
    expect(rows[0].conversationSources).toHaveLength(3);
  });

  it('keeps the transcript but suppresses all citations when Fresh or recall changes', () => {
    for (const access of [
      conversationSourceAccess([], undefined, false),
      conversationSourceAccess([], undefined, true, 'chat', true),
      conversationSourceAccess([{ id: 'chat', fresh: true }], undefined, true, 'chat'),
      conversationSourceAccess([], new Set(['chat']), true, 'chat'),
    ]) {
      expect(access.visibleMessages(rows)).toEqual([{ role: 'assistant', content: [] }]);
      expect(access.allows('other')).toBe(false);
    }
  });
});
