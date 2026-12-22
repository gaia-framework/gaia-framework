import assert from 'node:assert/strict';
import { runVersions } from './RunVersions.js';

describe('Admitted configuration revisions', () => {
  it('isolates owners and ignores message changes, and tool order', () => {
    const input = {
      runId: 'run', userId: 'owner', conversationId: 'chat', triggerMessageId: 'a', instructions: 'private',
      model: 'google/chat', trimmedMessageHistory: [], tools: [{ name: 'b' }, { name: 'a' }],
    };
    const first = runVersions(input);
    const second = runVersions({ ...input, triggerMessageId: 'b', tools: [...input.tools].reverse() });

    assert.deepEqual(first, second);
    assert(!JSON.stringify(first).includes('private'));
    assert.notEqual(runVersions({ ...input, userId: 'other' }).instructions, first.instructions);
    assert.notEqual(runVersions({ ...input, instructions: 'new' }).instructions, first.instructions);
    assert.notEqual(runVersions({ ...input, tools: [] }).tools, first.tools);
    assert.notEqual(runVersions({ ...input, model: 'google/new' }).settings, first.settings);
  });
});
