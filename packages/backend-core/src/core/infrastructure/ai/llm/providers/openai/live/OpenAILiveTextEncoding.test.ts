import assert from 'node:assert/strict';
import { assertLiveContextBudget, countLiveTextTokens, truncateLiveText } from './OpenAILiveTextEncoding.js';

describe('Live shared text encoding', () => {
  it('preserves the exact 500-token context boundary across repeated updates', () => {
    const boundary = ' a'.repeat(500);

    assert.equal(countLiveTextTokens(boundary), 500);

    for (let update = 0; update < 20; update++) {
      assert.doesNotThrow(() => assertLiveContextBudget(boundary));
      assert.throws(() => assertLiveContextBudget(boundary + ' a'), /Live context exceeds 500 tokens/);
    }
  });

  it('treats tokenizer markers in earlier chat messages as literal speech context', () => {
    const text = 'What does <|endoftext|> mean?';
    const length = countLiveTextTokens(text);
    assert.ok(length > 1);
    assert.equal(truncateLiveText(text, length), text);
    assert.equal(countLiveTextTokens(truncateLiveText(text, length - 1)), length - 1);
  });

  it('keeps short multilingual text intact and truncates using the same vocabulary', () => {
    const text = 'Weather in Toledo, Ohio. ¿Y mañana? 天气';

    assert.equal(truncateLiveText(text, 500), text);
    assert.equal(truncateLiveText(' a'.repeat(501), 500), ' a'.repeat(500));
    assert.equal(countLiveTextTokens(''), 0);
  });
});
