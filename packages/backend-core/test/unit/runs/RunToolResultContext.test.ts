import assert from 'node:assert/strict';
import { boundRunToolResult, readRunToolResultPage } from '../../../src/core/domain/services/runs/RunToolResultContext.js';
import { RunToolResultTool } from '../../../src/core/infrastructure/ai/tools/implementations/run-results/RunToolResultTool.js';
import type { RunApprovalService } from '../../../src/core/domain/services/runs/RunApprovalService.js';

const reference = { runId: 'run', checkpointId: 'checkpoint', providerCallId: 'call' };

describe('Run tool result working context', () => {
  it('leaves small values and media intact', () => {
    const value = { content: [{ type: 'image', mediaId: 'owned-media' }], text: 'Complete result' };

    assert.equal(boundRunToolResult(value, reference), value);
  });

  it('bounds large results without modifying their originals or hiding omitted media', () => {
    const value = { text: 'x'.repeat(100_000), image: { mediaId: 'owned-media' } };
    const original = structuredClone(value);
    const bounded = boundRunToolResult(value, reference) as Record<string, unknown>;

    assert.equal(bounded.truncated, true);
    assert.deepEqual(bounded.reference, reference);
    assert.match(String(bounded.message), /including any media/);
    assert.ok(JSON.stringify(bounded).length < 6_000);
    assert.deepEqual(value, original);
  });

  it('retrieves exact JSON across Unicode page boundaries', () => {
    const value = { text: '🙂'.repeat(20_000) };
    let offset = 0;
    let reconstructed = '';

    for (;;) {
      const page = readRunToolResultPage(value, offset, 127);
      reconstructed += page.content;

      if (!page.hasMore) break;

      offset = page.nextOffset;
    }

    assert.deepEqual(JSON.parse(reconstructed), value);
    assert.throws(() => readRunToolResultPage(value, -1), RangeError);
    assert.throws(() => readRunToolResultPage(value, 0, 8193), RangeError);
  });

  it('restricts model retrieval to the current durable Run and authenticated owner', async () => {
    const seen: unknown[][] = [];
    const service = {
      getOwnedToolResultForDelivery: async (...args: unknown[]) => {
        seen.push(args);

        return args[1] === 'owner' ? { kind: 'original', result: { providerCallId: 'call', output: { exact: 'value' }, executionStatus: 'succeeded' } } : null;
      },
    } as unknown as RunApprovalService;
    const tool = new RunToolResultTool(service.getOwnedToolResultForDelivery);
    const context = { userId: 'owner', runId: 'run', execution: { durable: true, maxToolCallRounds: null } };
    const page = await tool.read(reference, 'owner', context);

    assert.ok('content' in page);
    assert.deepEqual(JSON.parse(page.content), { exact: 'value' });
    assert.deepEqual(seen[0], ['run', 'owner', 'checkpoint', 'call', 'canonical']);
    assert.deepEqual(await tool.read(reference, 'other', context), { error: 'tool_result_unavailable' });
    assert.deepEqual(await tool.read({ ...reference, runId: 'other-run' }, 'owner', context), { error: 'tool_result_unavailable' });
    assert.equal(seen.length, 2);
  });
});
