import assert from 'node:assert/strict';
import { MemoryConsolidation, hypotheticalPlan } from './MemoryConsolidation.js';
import type { CognitiveMemoryStore } from '../../../domain/ports/repositories/knowledge/CognitiveMemoryStore.js';

describe('Hypothetical planning and consolidation', () => {
  it('does not let a model remove a qualification and convert a simulation into a real promise', async () => {
    const evidence = { text: 'What if I promise to submit the change on Friday?' };
    const store = {
      lease: async () => evidence,
      finish: async (original: unknown, claims: unknown[]) => {
        assert.equal(original, evidence);
        assert.deepEqual(claims, []);
        return true;
      },
    } as unknown as CognitiveMemoryStore;
    const worker = new MemoryConsolidation(store, { propose: async () => assert.fail('model invoked') });
    const result = await worker.runCycle(new AbortController().signal, 1);
    assert.deepEqual(result, { processed: 1, failed: 0 });
  });

  it('keeps direct statements eligible while excluding simulated schedules', () => {
    assert.equal(hypotheticalPlan('I will review the builds tomorrow.'), false);
    for (const input of [
      'What-if we ship on Tuesday?',
      'Suppose I ship Friday.',
      'Simulate a delayed delivery.',
    ])
      assert.equal(hypotheticalPlan(input), true);
  });
});
