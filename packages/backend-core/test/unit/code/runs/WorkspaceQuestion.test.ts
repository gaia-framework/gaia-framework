import assert from 'node:assert/strict';
import { workspaceGroup, workspaceQuestion } from '../../../../src/infrastructure/code/workspace/WorkspaceQuestion.js';

describe('Workspace clarification delivery', () => {
  const text = 'Which format, brief or detailed?';

  it('accepts two to five distinct questions and assigns fresh IDs without trusting supplied state', () => {
    for (const length of [2, 3, 4, 5]) {
      const input = Array.from({ length }, (_, i) => ({
        id: 'provided',
        text: 'Question ' + i + '?',
        draft: 'provided',
        skipped: true,
        options: ['One', 'One', 'Two'],
      }));
      const group = workspaceGroup(JSON.stringify(input))!;
      assert.equal(new Set([group.id, ...group.items!.map((item) => item.id)]).size, length + 1);
      for (const [index, item] of group.items!.entries()) {
        assert.notEqual(item.id, 'provided');
        assert.deepEqual(item, { id: item.id, text: input[index].text, options: ['One', 'Two'] });
      }
    }
  });

  it('rejects an invalid group as a whole', () => {
    const first = { text: 'What time?' };
    const six = Array.from({ length: 6 }, (_, i) => ({ text: String(i) }));
    for (const input of [
      [],
      [first],
      six,
      '[',
      [first, null],
      [first, { text: '' }],
      [first, { text: 'what    TIME?' }],
      [first, { text: 'x'.repeat(1001) }],
    ])
      assert.equal(workspaceGroup(input), undefined);
  });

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
