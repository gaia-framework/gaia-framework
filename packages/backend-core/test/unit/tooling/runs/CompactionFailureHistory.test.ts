import assert from 'node:assert/strict';
import { faultSeedHistory } from '../../../acceptance/runs/CompactionFailureHistory.ts';
import { assertUniqueToolCalls, stressFacts } from '../../../acceptance/runs/PortableRetentionStress.ts';
import { compactionFailureDriver, offlineCompactionTransport } from '../../../acceptance/runs/CompactionFailureDriver.ts';

describe('Compaction crash fixture complete-window tool identities', () => {
  it('uses distinct initial and appended audit IDs in both flattened provider formats', () => {
    const facts = stressFacts('unique-crash-history', 0).slice(0, 6);
    const entries = faultSeedHistory(facts, 2);
    const ids = entries.filter(entry => entry.role === 'assistant' && entry.toolCallId).map(entry => entry.toolCallId);
    assert(ids.includes('audit-0'));
    assert(ids.includes('audit-100'));
    assert.equal(new Set(ids).size, ids.length);
    for (const provider of ['offline-native', 'offline-portable'] as const) {
      const driver = compactionFailureDriver(provider, offlineCompactionTransport(facts), facts);
      const window = driver.entries(entries);
      assertUniqueToolCalls(window);
      assert.throws(() => assertUniqueToolCalls([...window, ...window]), assert.AssertionError);
    }
  });
});
