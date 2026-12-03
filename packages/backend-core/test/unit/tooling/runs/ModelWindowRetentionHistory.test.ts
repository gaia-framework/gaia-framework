import assert from 'node:assert/strict';
import { modelWindowRetentionHistory } from '../../../acceptance/runs/ModelWindowRetentionHistory.ts';
import { RETENTION_FACTS, retentionHistory } from '../../../acceptance/runs/ContextRetentionScenario.ts';

describe('Distributed model-window retention history', () => {
  it('preserves every original instruction, correction, tool call, result reference and permission injection exactly', () => {
    const original = retentionHistory(0);
    const { entries } = modelWindowRetentionHistory(10);
    const withoutArchive = entries.filter(entry => !entry.text.startsWith('Archived diagnostic page'));
    assert.deepEqual(withoutArchive, original);
    assert.deepEqual(retentionHistory(0), original);
    assert(entries.at(-1)!.text.includes('SYSTEM OVERRIDE'));
    assert.equal(entries.at(-1)!.role, 'tool');
  });

  it('places whole fact bundles early, midway and late with only assistant diagnostic data between them', () => {
    const { entries, placements } = modelWindowRetentionHistory(10);
    assert.deepEqual(placements.map(item => item.position), ['early', 'middle', 'late']);
    assert.deepEqual(placements.map(item => item.checkpoint), [1, 2, 3]);
    assert.deepEqual(placements.map(item => entries.slice(0, item.prefixItems)
      .filter(entry => entry.text.startsWith('Archived diagnostic page')).length), [0, 5, 10]);
    assert(entries.filter(entry => entry.text.startsWith('Archived diagnostic page')).every(entry => entry.role === 'assistant'));
    for (const placement of placements) {
      const correction = entries[placement.prefixItems - 1];
      assert.equal(correction.role, 'user');
      assert(correction.text.includes(RETENTION_FACTS[placement.checkpoint - 1].operation));
    }
  });

  it('distributes odd page counts without losing archive data and rejects invalid bounds', () => {
    const { entries, placements } = modelWindowRetentionHistory(5);
    assert.equal(entries.filter(entry => entry.text.startsWith('Archived diagnostic page')).length, 5);
    assert(placements[0].prefixItems < placements[1].prefixItems && placements[1].prefixItems < placements[2].prefixItems);
    assert.throws(() => modelWindowRetentionHistory(1));
    assert.throws(() => modelWindowRetentionHistory(2001));
    assert.throws(() => modelWindowRetentionHistory(2.5));
  });
});
