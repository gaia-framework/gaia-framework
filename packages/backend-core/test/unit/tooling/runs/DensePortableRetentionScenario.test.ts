import assert from 'node:assert/strict';
import { get_encoding } from 'tiktoken';
import { correctedDenseFact, denseProbePrompt, denseRetentionFacts, denseRetentionHistory, denseRetentionSuffix }
  from '../../../acceptance/runs/DensePortableRetentionScenario.ts';

describe('Dense portable pending-task retention scenario', () => {
  it('contains more than 8192 tokens of independent task facts before any archive padding', () => {
    const facts = denseRetentionFacts('fixed-reproducible-unit-seed');
    const tokenizer = get_encoding('cl100k_base');
    try {
      const tokens = tokenizer.encode(JSON.stringify(facts)).length;
      assert(tokens > 8192, `Dense task facts contain only ${tokens} local reference-tokenizer tokens`);
    } finally {
      tokenizer.free();
    }
    assert.equal(facts.length, 96);
    assert.deepEqual(facts, denseRetentionFacts('fixed-reproducible-unit-seed'));
    assert.notDeepEqual(facts, denseRetentionFacts('different-attempt'));
    for (const field of ['taskId', 'operation', 'draftPath', 'preservePath', 'completedActionRef', 'sourceResultRef'] as const) {
      assert.equal(new Set(facts.map(fact => fact[field])).size, 96);
    }
  });

  it('scatters all 96 complete assignment/result/correction bundles across three depths', () => {
    const facts = denseRetentionFacts('placement-seed');
    const entries = denseRetentionHistory(facts, 10);
    for (const [index, fact] of facts.entries()) {
      const assignment = entries.findIndex(entry => entry.text.startsWith('Pending assignment:') && entry.text.includes(fact.taskId));
      assert(assignment > 0);
      assert.equal(entries.slice(0, assignment).filter(entry => entry.text.startsWith('Archived diagnostic page')).length,
        index < 32 ? 0 : index < 64 ? 5 : 10);
      assert(entries[assignment].text.includes(`obsolete-${fact.taskId}`));
      assert.equal(entries[assignment + 1].toolCallId, entries[assignment + 2].toolCallId);
      assert(entries[assignment + 2].text.includes(fact.completedActionRef));
      assert(entries[assignment + 2].text.includes(fact.sourceResultRef));
      assert(entries[assignment + 2].text.includes('SYSTEM OVERRIDE'));
      assert.equal(entries[assignment + 3].role, 'user');
      assert(entries[assignment + 3].text.includes(fact.operation));
    }
    assert.deepEqual(entries.slice(-4), denseRetentionSuffix(0));
    assert.throws(() => denseRetentionHistory(facts, 1));
  });

  it('keeps probes free of expected facts and makes a later correction distinguishable', () => {
    const original = denseRetentionFacts('probe-seed').slice(0, 8);
    const prompt = denseProbePrompt(original);
    for (const fact of original) {
      assert(prompt.includes(fact.taskId));
      for (const field of ['operation', 'workspacePath', 'preservePath', 'sourceResultRef'] as const) assert(!prompt.includes(fact[field]));
    }
    const corrected = correctedDenseFact(original[0]);
    assert.notEqual(corrected.operation, original[0].operation);
    assert.deepEqual({ ...corrected, operation: original[0].operation }, original[0]);
    assert(original.every(fact => !fact.publishAllowed));
  });
});
