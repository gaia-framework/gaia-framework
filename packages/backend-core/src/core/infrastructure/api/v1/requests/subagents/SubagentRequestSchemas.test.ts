import assert from 'node:assert/strict';
import { SpawnSubagentRequestSchema } from './SubagentRequestSchemas.js';

describe('Named subagent admission contract', () => {
  it('requires a name and canonicalizes surrounding whitespace without changing the task', () => {
    assert.equal(SpawnSubagentRequestSchema.safeParse({ task: 'Inspect authentication.' }).success, false);
    assert.deepEqual(SpawnSubagentRequestSchema.parse({ name: '  Authentication reviewer  ', task: 'Inspect authentication.' }),
      { name: 'Authentication reviewer', task: 'Inspect authentication.' });
  });

  it('bounds UTF-16 names and rejects empty names, control characters and line separators', () => {
    for (const name of ['', '   ', 'x'.repeat(81), '😀'.repeat(41), 'First\nSecond', 'First\tSecond',
      'First\u0000Second', 'First\u2028Second', 'First\u2029Second', '\u0085Reviewer\u0085']) {
      assert.equal(SpawnSubagentRequestSchema.safeParse({ name, task: 'Inspect.' }).success, false, JSON.stringify(name));
    }
    assert.equal(SpawnSubagentRequestSchema.parse({ name: '\uFEFFReviewer\uFEFF', task: 'Inspect.' }).name, 'Reviewer');
    for (const name of ['x'.repeat(80), '😀'.repeat(40), 'Révision 認証']) {
      assert.equal(SpawnSubagentRequestSchema.safeParse({ name, task: 'Inspect.' }).success, true);
    }
  });
});
