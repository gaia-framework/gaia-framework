import type { ToolInfo } from '@gaia-framework/browser-sdk';
import { describe, expect, it } from 'vitest';
import { filterToolsByQuery } from './ToolSettings';

const conversationRecall: ToolInfo = {
  id: 'conversationRecall',
  description: 'Source-grounded recall of authorized past conversations',
  provider: 'gaia-framework',
  functions: [
    {
      name: 'search_conversations',
      description: 'Search authorized past conversations',
      parameters: { type: 'object', properties: {} },
    },
    {
      name: 'get_recent_conversations',
      description: 'List authorized conversations by recency',
      parameters: { type: 'object', properties: {} },
    },
  ],
};

describe('filterToolsByQuery', () => {
  it('keeps every function when the query matches the tool', () => {
    const [tool] = filterToolsByQuery([conversationRecall], 'recall');

    expect(tool.functions.map(func => func.name)).toEqual([
      'search_conversations',
      'get_recent_conversations',
    ]);
  });

  it('narrows functions when only a function matches the query', () => {
    const [tool] = filterToolsByQuery([conversationRecall], 'recent');

    expect(tool.functions.map(func => func.name)).toEqual([
      'get_recent_conversations',
    ]);
  });
});
