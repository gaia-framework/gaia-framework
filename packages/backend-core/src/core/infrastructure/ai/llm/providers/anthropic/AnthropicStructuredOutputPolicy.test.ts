import { expect } from 'chai';
import { AIExecutionFailure } from '../../../../../domain/errors/AIExecutionFailure.js';
import { anthropicModelInfo } from './AnthropicConfig.js';
import { anthropicStructuredOutputConfig, assertAnthropicStructuredOutput, supportsAnthropicStructuredOutput } from './AnthropicStructuredOutputPolicy.js';

const schema = { name: 'private_review', schema: { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'], additionalProperties: false } };

describe('Anthropic structured-output model boundaries', () => {
  it('retains native private schemas for every explicitly registered supported profile including Haiku5.5', () => {
    for (const model of anthropicModelInfo) expect(supportsAnthropicStructuredOutput(model.id), model.id).to.equal(true);

    expect(anthropicStructuredOutputConfig('anthropic/claude-haiku-5-5', 'claude-haiku-5-5', 'low', schema)).to.deep.equal({
      effort: 'low', format: { type: 'json_schema', schema: schema.schema },
    });
  });

  it('does not infer a configured capability from an unregistered suffix, raw model, foreign provider or lookalike', () => {
    for (const model of ['anthropic/claude-haiku-5-5-20261021', 'claude-haiku-5-5', 'azure_foundry/claude-haiku-5-5',
      'anthropic/claude-haiku-5-50', 'anthropic/claude-haiku-5-5x', 'anthropic/claude-haiku-5', 'anthropic/unknown']) {
      expect(supportsAnthropicStructuredOutput(model), model).to.equal(false);
      expect(() => assertAnthropicStructuredOutput(model, schema, false)).to.throw(AIExecutionFailure).with.property('code', 'provider_request_rejected');
    }

    expect(() => assertAnthropicStructuredOutput('anthropic/claude-haiku-5-5', schema, true)).to.throw(AIExecutionFailure).with.property('code', 'provider_request_rejected');
  });

  it('preserves ordinary model defaults and old Haiku4.5 effort behavior', () => {
    expect(anthropicStructuredOutputConfig('anthropic/claude-haiku-5-5', 'claude-haiku-5-5', undefined, undefined)).to.be.undefined;
    expect(anthropicStructuredOutputConfig('anthropic/claude-haiku-4-5-20251001', 'claude-haiku-4-5-20251001', 'low', schema)).to.deep.equal({
      format: { type: 'json_schema', schema: schema.schema },
    });
  });
});
