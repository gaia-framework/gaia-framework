import { expect } from 'chai';
import { RunContextManager } from '../../../../../application/services/runs/RunContextManager.js';
import { RunContextManagementError } from '../../../../../domain/errors/RunContextManagementError.js';
import { estimateChatRequestTokens } from './ChatContextTokenEstimator.js';

describe('Conservative chat context token estimator', () => {
  for (const type of ['image', 'document']) {
    it(`rejects native Anthropic ${type} blocks instead of counting encoded media as text`, () => {
      const request = {
        messages: [{
          role: 'user',
          content: [{
            type,
            source: {
              type: 'base64',
              media_type: type === 'image' ? 'image/png' : 'application/pdf',
              data: 'encoded-native-media',
            }
          }]
        }]
      };
      let failure: unknown;

      try {
        estimateChatRequestTokens(request);
      } catch (error) {
        failure = error;
      }

      expect(failure).to.be.instanceOf(RunContextManagementError).with.property('reason', 'unsupported');
    });
  }

  it('still counts the complete text request and tool envelope conservatively', () => {
    const request = {
      messages: [{ role: 'user', content: [{ type: 'text', text: '🌎' }] }],
      tools: [{ name: 'lookup', parameters: { type: 'object' } }]
    };

    expect(estimateChatRequestTokens(request)).to.be.greaterThan(estimateChatRequestTokens({ messages: request.messages }));
    expect(estimateChatRequestTokens(request)).to.be.lessThan(Buffer.byteLength(JSON.stringify(request), 'utf8') + 64);
  });

  it('preserves native media checkpoints when context management is explicitly disabled', async () => {
    const messages = [{
      role: 'user',
      content: [{ type: 'image', source: { type: 'url', url: 'https://fixture.invalid/image' } }]
    }];
    const prepared = await new RunContextManager().prepare(messages, { mode: 'disabled' });

    expect(prepared).to.deep.equal({ items: messages, compacted: false });
    expect(messages[0].content[0].source.url).to.equal('https://fixture.invalid/image');
  });
});
