import assert from 'node:assert/strict';
import type Anthropic from '@anthropic-ai/sdk';
import { RunContextContentUnsupportedError } from '../../../../../domain/errors/RunContextContentUnsupportedError.js';
import { estimateChatRequestTokens } from '../../context/counting/ChatContextTokenEstimator.js';
import { withBrowserScreenshots } from './AnthropicBrowserScreenshots.js';

const image = { type: 'input_image', image_url: 'data:image/jpeg;base64,/9j/AA==', detail: 'high' };
const capture = JSON.stringify([image]);
const browser = { type: 'tool_use', name: 'code_browser', id: 'view', input: { op: 'screenshot' } } as const;
const result = { type: 'tool_result', tool_use_id: 'view', content: capture } as const;

describe('Anthropic browser screenshots', () => {
  it('keeps Azure’s text-only fallback from estimating pixels as base64 text', () => {
    const messages: Anthropic.Messages.MessageParam[] = [
      { role: 'assistant', content: [browser] },
      { role: 'user', content: [result] },
    ];

    assert.throws(
      () => estimateChatRequestTokens({ messages: withBrowserScreenshots(messages) }),
      RunContextContentUnsupportedError,
    );
  });

  it('matches only successful Code results by ID in their own tool turn', () => {
    const other = { ...result, tool_use_id: 'other' };
    const messages: Anthropic.Messages.MessageParam[] = [
      { role: 'assistant', content: [browser, { ...browser, name: 'other_tool', id: 'other' }] },
      { role: 'user', content: [other, result] },
      { role: 'assistant', content: [{ ...browser, name: 'other_tool' }] },
      { role: 'user', content: [result] },
    ];
    const request = withBrowserScreenshots(messages);

    assert.deepEqual(request[1].content, [other, {
      ...result,
      content: [{ type: 'image', source: { type: 'base64', data: '/9j/AA==', media_type: 'image/jpeg' } }],
    }]);
    assert.equal(request[0], messages[0]);
    assert.equal(request[3], messages[3]);
    assert.equal(withBrowserScreenshots(request), request);
    assert.equal(result.content, capture);
  });

  it('leaves errors, unpaired results, malformed images and ordinary tool output untouched', () => {
    for (const block of [
      { ...result, is_error: true },
      { ...result, tool_use_id: 'foreign' },
      { ...result, content: '{"available":["click"]}' },
      { ...result, content: '[incomplete' },
      { ...result, content: JSON.stringify([image, image]) },
      { ...result, content: JSON.stringify([{ ...image, image_url: 'https://example.org/page.jpg' }]) },
      { ...result, content: JSON.stringify([{ ...image, image_url: 'data:image/jpeg;base64,/9j/!!!!' }]) },
    ]) {
      const messages: Anthropic.Messages.MessageParam[] = [
        { role: 'assistant', content: [browser] },
        { role: 'user', content: [block] },
      ];
      assert.equal(withBrowserScreenshots(messages), messages);
    }
  });
});
