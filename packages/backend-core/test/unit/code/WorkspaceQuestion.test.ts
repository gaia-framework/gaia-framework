import assert from 'node:assert/strict';
import { workspaceQuestion } from '../../../src/infrastructure/code/WorkspaceQuestion.js';

describe('Workspace clarification delivery', () => {
  const text = 'Which format, brief or detailed?';

  it('accepts a question delivered in the path slot without inventing choices', () => {
    assert.deepEqual(workspaceQuestion('', text), { text, options: [] });
    assert.deepEqual(workspaceQuestion('Format?', text), { text: 'Format?', options: [] });
  });

  it('keeps valid suggested answers with both encoded and decoded arrays', () => {
    const options = ['Brief', 'Detailed'];
    for (const path of [options, JSON.stringify(options)]) {
      assert.deepEqual(workspaceQuestion(text, path), { text, options });
    }
  });

  it('keeps the free-text question when suggested answers are missing or invalid', () => {
    for (const path of [undefined, '[]', '[', {}, [2], [' '], ['a'.repeat(121)], Array(6).fill('too many')]) {
      assert.deepEqual(workspaceQuestion(text, path), { text, options: [] });
    }
  });

  it('requests correction instead of presenting a path, JSON or an oversized question', () => {
    for (const path of ['', 'hello.js', '["hidden"]', '[invalid?', 'a'.repeat(1000) + '?']) {
      assert.equal(workspaceQuestion('', path), undefined);
    }
    assert.equal(workspaceQuestion('a'.repeat(1001), text), undefined);
  });
});
