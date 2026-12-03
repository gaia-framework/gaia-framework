import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { startSubagentBackendFixture } from '../../../integration/subagents/support/backend/SubagentBackendFixture.ts';
import { hostedCartModel } from './HostedCartRun.ts';

export async function openHostedCartBackend() {
  const fixture = await startSubagentBackendFixture({ responsesCart: true });
  try {
    const tools = [{ name: 'drive_through_cart' }, { name: 'approval_demo' }];
    const chat = await fixture.request('/conversations', { model: hostedCartModel, title: 'Local hosted cart', tools });
    assert.equal(chat.status, 200);
    const conversationId = z.string().parse(chat.value.id);

    async function submit(name: string, args: Record<string, unknown>, callId = randomUUID() as string) {
      const run = await fixture.request('/runs', { conversationId, model: hostedCartModel, tools,
        execution: { durable: true, maxToolCallRounds: 4 }, providerStreamingEnabled: false,
        content: [{ type: 'text', text: JSON.stringify({ callId, name, arguments: args }) }] });
      assert([200, 201, 202].includes(run.status), JSON.stringify(run));
      return z.string().parse(run.value.runId);
    }

    async function outcome(runId: string, signal?: AbortSignal) {
      const deadline = Date.now() + 25000;
      do {
        signal?.throwIfAborted();
        const current = await fixture.request('/runs/' + runId);
        assert.equal(current.status, 200);
        assert(!['cancelled', 'failed', 'timeout'].includes(String(current.value.status)), JSON.stringify(current.value));
        if (current.value.status === 'completed') {
          const result = await fixture.request('/runs/' + runId + '/result');
          const message = z.object({ content: z.array(z.object({ type: z.string(), text: z.string().optional() })) }).parse(result.value.message);
          const item = message.content.find(part => part.type === 'text');
          assert(item?.text);

          return z.object({ providerCallId: z.string(), status: z.string(), output: z.unknown() }).parse(JSON.parse(item.text));
        }
        await delay(75);
      } while (Date.now() < deadline);
      throw new Error('Timed out waiting for durable cart Run ' + runId);
    }

    return { fixture, submit, outcome };
  } catch (error) {
    await fixture.close();
    throw error;
  }
}
