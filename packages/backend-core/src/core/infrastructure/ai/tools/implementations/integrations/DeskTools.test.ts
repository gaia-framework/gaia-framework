import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { ToolExecutionContext } from '../../../../../domain/models/tools/ToolExecutionContext.js';
import { isMemoryToolReference } from '../../../../../domain/services/memory/FreshChatPolicy.js';
import { ToolArgumentDisplayService } from '../../../../../domain/services/tools/ToolArgumentDisplayService.js';
import { deskTools } from './DeskTools.js';

describe('Assistant-led Personal desk tools', () => {
  const context: ToolExecutionContext = {
    userId: 'owner', runId: 'run', conversation: { id: 'private' },
  };
  function fixture() {
    const seen: unknown[] = [];
    const prepare = async (owner: string, conversation: string, input: unknown) => {
      seen.push({ owner, conversation, input });

      return { status: 'pending', revision: 1, reviewId: randomUUID() };
    };
    const tools = deskTools({
      mail: prepare, action: prepare, find: async (_owner, input) => { seen.push(input); return { entries: [] }; },
    }, { privateChat: async (owner, id) => owner === 'owner' && id === 'private' });

    return { seen, tools, run: (input: unknown, ctx: ToolExecutionContext) =>
      tools[1].handler(input, 'owner', ctx.conversation?.id, ctx) };
  }

  it('keeps the provider schema portable but validates all strings and nested sources at execution', async () => {
    const { tools, run, seen } = fixture();
    for (const tool of tools) {
      assert(isMemoryToolReference(tool.schema.name));
      assert(tool.schema.description.length <= 1024, tool.schema.name + ' exceeds the Azure tool description limit');
      assert.doesNotMatch(JSON.stringify(tool.schema.parameters), /"pattern"/);
    }
    for (const args of [{ body: '\u0000' }, { to: ['not-a-mailbox'] }, { decision: 'approve' },
      { recipientSources: [{ provider: 'local', id: '..', version: '1', email: 'alex@example.org' }] }])
      assert.equal((await run(args, context)).status, 'needs_input');
    assert.equal(seen.length, 0);
    const result = await run({ title: 'Update', body: 'Hello' }, context);
    assert.equal(result.status, 'pending');
    const receipt = tools[1].resultDisplay?.({ ...result, body: 'sensitive' });
    assert.deepEqual(receipt, { status: 'pending', deskReviewId: result.reviewId, deskRevision: 1 });
    const display = new ToolArgumentDisplayService();
    for (const tool of tools.slice(1)) {
      const displayPolicy = tool.argumentDisplay;
      const saved = display.buildDisplayArguments({ rawArguments: receipt, displayPolicy });
      assert.deepEqual(saved, { value: receipt, redactions: [], collapsed: [] });
      const args = display.buildDisplayArguments({ rawArguments: { reviewId: 'private', revision: 1, body: 'secret' }, displayPolicy });
      assert.equal(args.redactions.length, 3);
      assert.deepEqual(tool.resultDisplay?.({ ...result, reviewId: 'fake' }), { status: 'needs_input' });
    }
    assert.deepEqual(tools[0].resultDisplay?.({ entries: ['private'] }), { message: 'Personal desk lookup' });
    assert.equal(seen.length, 1);
  });

  it('denies access outside an authorized regular private run', async () => {
    const { seen, run } = fixture();
    for (const changes of [
      { workflowOperationId: 'job' }, { runId: undefined }, { userId: 'other' }, { subagentCoordination: true },
      { conversation: { id: 'shared' } }, { contextScope: { fresh: true } }, { contextScope: { mode: 'project-only' } },
    ]) {
      await assert.rejects(async () => run({ title: 'Update', body: 'Hello' }, { ...context, ...changes } as ToolExecutionContext));
    }
    assert.deepEqual(seen, []);
  });
});
