import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import sinon from 'sinon';
import type { LLMResponseOptions } from '../../../../src/core/domain/ports/ai/llm/LLMProvider.ts';
import type { ApprovalAwareToolCallCoordinator } from '../../../../src/core/domain/services/runs/ApprovalAwareToolCallCoordinator.ts';
import type { RunExecutionSession } from '../../../../src/core/domain/services/runs/RunExecutionSession.ts';
import { ToolRoundBudget } from '../../../../src/core/domain/services/runs/ToolRoundBudget.ts';
import {
  LONGEVITY_MARKER, LONGEVITY_MODEL, subagentDurableLongevityProvider,
  type LongevityState
} from '../../subagents/support/longevity/SubagentLongevityProvider.ts';

describe('Controlled longevity stream sequencing', () => {
  const sandbox = sinon.createSandbox();
  const directories: string[] = [];

  afterEach(async () => {
    sandbox.restore();

    for (const directory of directories.splice(0)) {
      assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
      assert(basename(directory).startsWith('gaia-longevity-stream-test-'));
      await rm(directory, { recursive: true, force: true });
    }
  });

  async function setup(text: string) {
    const directory = await mkdtemp(join(tmpdir(), 'gaia-longevity-stream-test-'));

    directories.push(directory);
    sandbox.stub(process, 'env').value({
      ...process.env,
      GAIA_SUBAGENT_FIXTURE_PROCESS: 'true',
      GAIA_SUBAGENT_LONGEVITY_DIRECTORY: directory,
      GAIA_SUBAGENT_LONGEVITY_WORKSPACE: 'false'
    });
    const order: string[] = [];
    const executionSession: RunExecutionSession = {
      authority: { runId: 'owned-run', ownerId: 'owned-worker' },
      toolRoundBudget: new ToolRoundBudget(null),
      prepareExternalTurn: async <T>(_binding: unknown, messages: T[]) => messages,
      getPreparedInput: () => [],
      async prepareRequest(_binding, input, adapter) {
        order.push('prepare');
        assert(adapter);
        await assert.rejects(adapter.compact([...input], 1024), /Compaction is disabled/);

        return [...input];
      },
    };
    const options: LLMResponseOptions = {
      runId: 'owned-run',
      userId: 'owner',
      model: LONGEVITY_MODEL,
      messages: [{ role: 'user', content: [{ type: 'text', text }] }],
      toolExecutionContext: {
        userId: 'owner',
        subagentBudget: true,
        executionSession,
        beforeModelContinuation: async () => {
          order.push('continuation');
        }
      }
    };
    const coordinator: ApprovalAwareToolCallCoordinator<LongevityState> = {
      async *execute(batch) {
        order.push('tool');
        assert.equal(batch.calls[0].toolName, 'subagent_report');
        assert.match(String((batch.calls[0].arguments as { message: string }).message), /^Final durable milestone/);
        yield {
          kind: 'completed',
          continuation: batch.continuation,
          outcomes: [{
            providerCallId: batch.calls[0].providerCallId,
            status: 'completed',
            outcome: 'completed',
            retryable: false,
            output: { id: 'report' }
          }]
        };
      },
      async *resume() {
        yield* [];
        assert.fail('No checkpoint resume expected');
      },
    };
    const provider = await subagentDurableLongevityProvider.create({ toolCalls: coordinator });

    assert(provider.getResponseEvents);

    return { directory, options, order, executionSession, events: () => provider.getResponseEvents!(options) };
  }

  it('checks retained canonical history before preparing or executing more child work', async () => {
    const fixture = await setup(`Reuse retained ${LONGEVITY_MARKER}`);

    await assert.rejects(fixture.events().next(), /original canonical result/);
    assert.deepEqual(fixture.order, []);
    assert.equal(fixture.executionSession.toolRoundBudget.consumed, 0);
  });

  it('preserves retained history, release, tool, durable acknowledgement and final-answer order', async () => {
    const fixture = await setup(`Reuse retained ${LONGEVITY_MARKER}`);

    fixture.options.messages.unshift({
      role: 'assistant',
      content: [{ type: 'text', text: `Longevity child completed ${LONGEVITY_MARKER}` }]
    });
    await writeFile(join(fixture.directory, 'longevity-release-owned-run'), 'released');
    const events = [];

    for await (const event of fixture.events())
      events.push(event);

    assert.deepEqual(fixture.order, ['prepare', 'tool', 'continuation']);
    assert.equal(fixture.executionSession.toolRoundBudget.consumed, 1);
    const history = JSON.parse(await readFile(join(fixture.directory, 'longevity-retained-history-owned-run.json'), 'utf8'));

    assert.equal(history.originalResultPresent, true);
    const ack = JSON.parse(await readFile(join(fixture.directory, 'longevity-ack-owned-run.json'), 'utf8'));

    assert.equal(ack.phase, 'final-report');
    assert.equal(ack.turn, 1);
    assert.equal(events.length, 1);
    assert.equal(events[0].type, 'message.completed');
    const final = events[0];

    assert(final && 'message' in final && final.message);
    assert.deepEqual(final.message.content, [{ type: 'text', text: `Longevity child completed ${LONGEVITY_MARKER}` }]);
  });
});
