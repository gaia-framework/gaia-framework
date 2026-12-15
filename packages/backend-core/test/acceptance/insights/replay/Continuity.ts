import assert from 'node:assert/strict';
import { day } from '../../../../src/modules/proactive-intelligence/domain/Insight.js';
import { minute, owner, replay, start, east, west } from './Engine.js';

// Advance the same SQL owner across 24 monthly checkpoints. Simulate two
// snapshots of one notification, changing which client acknowledges first.
export async function deviceHistory() {
  return replay({ preferences: { dailyLimit: 1 } }, async (engine) => {
    const sent = new Set<string>();
    for (let month = 0; month < 24; month++) {
      const at = start + month * 31 * day;
      engine.now = at;
      engine.records = [engine.event('failure', 'Check failed for archive ' + month)];
      const [notice, ...extra] = await engine.scan();
      assert.deepEqual(extra, [], 'Duplicate interruption on another device');
      assert(notice && !sent.has(notice.id));
      sent.add(notice.id);
      const read = () => engine.api.get(owner, notice.itemId);
      const [desktop, phone] = await Promise.all([read(), read()]);
      const [first, late] = month % 2 ? [desktop, phone] : [phone, desktop];
      const receipt = { action: 'received' as const, notificationId: notice.id, revision: first.revision };
      await Promise.all([
        engine.api.response(owner, first.id, receipt),
        engine.api.response(owner, late.id, receipt),
      ]);
      await engine.api.response(owner, first.id, { action: 'acknowledge', revision: first.revision });
      await assert.rejects(engine.api.response(owner, late.id, receipt), { statusCode: 409 });
      const current = await read();
      assert.equal(current.delivery?.events.filter((e) => e.stage === 'received').length, 1);
      assert.equal(current.delivery?.acknowledged, true);
      assert.deepEqual(await engine.scan(at + 65 * minute), []);
    }
    assert.equal(engine.attempts.length, 24);
    return {
      months: 24,
      devices: 2,
      uniqueNotifications: sent.size,
      acknowledged: 24,
      duplicateNotices: engine.duplicateNotices,
    };
  });
}

export async function providerOutage() {
  return replay({ scopes: [east, west], rules: { alertProjects: ['east', 'west'] } }, async (engine) => {
    engine.failedSources.add('east');
    engine.records = [engine.event('failure', 'Outdated deployment failure', east)];
    for (let i = 0; i < 7; i++) {
      engine.now = start + i * day;
      const independent = engine.event('failure', 'Independent failure ' + i, west);
      engine.records = [engine.records[0], independent];
      const notices = await engine.scan();
      assert.equal(notices.length, 1);
      assert.equal(notices[0].itemId, (await engine.inbox(west))[0].id);
    }
    engine.failedSources.clear();
    engine.now = start + 7 * day;
    const current = engine.event('failure', 'New deployment failure', east);
    engine.records = [engine.records[0], current];
    const results = await engine.scan();
    assert.equal(results.length, 1);
    const latest = await engine.api.get(owner, results[0].itemId);
    const staleDelivered = Number(latest.title !== current.title);
    assert.equal(staleDelivered, 0, 'Recovery delivered an outdated failure');
    assert.deepEqual(await engine.scan(engine.now + 65 * minute), []);
    return {
      outageDays: 7,
      independentNotices: engine.attempts.length - results.length,
      currentAfterRecovery: results.length,
      staleDelivered,
    };
  });
}
