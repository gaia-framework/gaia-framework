import assert from 'node:assert/strict';
import { iso } from '../../../../src/modules/proactive-intelligence/domain/Insight.js';
import { east, minute, owner, replay, start, west, type Engine } from './Engine.js';

async function interrupted(engine: Engine) {
  engine.promise('dock', 'I must survey the upper deck by 1:25 PM today.');
  engine.transport = 'interrupted';
  const [reserved, ...extra] = await engine.scan();
  assert.deepEqual(extra, [], 'Created multiple reservations during the write outage');
  assert(reserved, 'Expected a reservation before the transport error');
  engine.transport = 'accepted';
  const pending = await engine.api.get(owner, reserved.itemId);
  assert.equal(pending.delivery?.attempts, 0);
  assert.equal(pending.delivery?.notificationId, reserved.id);
  return { reserved, pending };
}

export function notificationRecovery() {
  return replay({ preferences: { level: 'balanced', dailyLimit: 1 } }, async (engine) => {
    const { reserved } = await interrupted(engine);
    engine.busy = true;
    assert.deepEqual(await engine.scan(start + 16 * minute), [], 'Recovery interrupted a busy owner');
    engine.busy = false;
    const retry = await engine.scan(start + 17 * minute);
    assert.deepEqual(
      retry.map((attempt) => attempt.id),
      [reserved.id],
      'Stalled or duplicate reservation',
    );
    assert.deepEqual(await engine.scan(start + 18 * minute), []);
    const current = await engine.api.get(owner, reserved.itemId);
    assert.equal(current.delivery?.stage, 'accepted');
    assert.equal(current.delivery?.attempts, 1);
    return {
      expected: 1,
      recovered: retry.length,
      blockedWhileBusy: 1,
      extraNotifications: retry.length - 1,
    };
  });
}

export function revokedDuringOutage(
  mode: 'withdraw' | 'pause' | 'acknowledge' | 'expire' | 'delete' | 'offline' | 'quiet' | 'read',
) {
  return replay({ preferences: { level: 'balanced' } }, async (engine) => {
    const { pending } = await interrupted(engine);
    switch (mode) {
      case 'read':
        await engine.api.feedback(owner, pending.id, { revision: pending.revision, action: 'read' });
        break;
      case 'offline':
        engine.offline = true;
        break;
      case 'quiet':
        await engine.api.save(owner, { revision: 1, quietStart: '13:10', quietEnd: '14:00' });
        break;
      case 'withdraw':
        await engine.api.save(owner, { revision: 1, sources: [] });
        break;
      case 'pause':
        await engine.api.save(owner, { revision: 1, paused: true });
        break;
      case 'acknowledge':
        await engine.api.response(owner, pending.id, { revision: pending.revision, action: 'acknowledge' });
        break;
      case 'delete':
        engine.statements = [];
        break;
      case 'expire':
        engine.now = start + 26 * minute;
    }
    assert.deepEqual(await engine.scan(Math.max(engine.now, start + 17 * minute)), [], mode);
    assert.deepEqual(await engine.scan(engine.now + minute), [], mode);
    return mode;
  });
}

export function connectedRecovery() {
  return replay(
    {
      scopes: [east, west],
      rules: { alertProjects: ['east', 'west'], bypassCooldown: true },
      preferences: { level: 'balanced' },
    },
    async (engine) => {
      engine.promise('inspect', 'I will test the rain gauge at 13:21 today.', east);
      engine.promise('inspect', 'I need to post the measurements at 13:16 today.', west);
      engine.failedSources.add('west');
      const first = await engine.scan();
      assert.deepEqual(
        first.map((x) => x.itemId),
        (await engine.inbox(east)).map((x) => x.id),
      );
      assert.equal(first.length, 1, 'One failing destination starved another');
      engine.failedSources.clear();
      const restored = await engine.scan(start + 4 * minute);
      assert.deepEqual(
        restored.map((x) => x.itemId),
        (await engine.inbox(west)).map((x) => x.id),
      );
      assert.equal(restored.length, 1, 'Recovered source was not checked in time');
      assert.deepEqual(await engine.scan(start + 5 * minute), []);
      return { expected: 2, delivered: first.length + restored.length, delayedUntilSourceRecovered: 1 };
    },
  );
}

export function protectedDelivery() {
  return replay(
    {
      preferences: { level: 'balanced', dailyLimit: 4 },
      rules: { retryMinutes: 5, retryLimit: 3, bypassCooldown: true },
    },
    async (engine) => {
      engine.promise('survey', 'I will file my survey notes at 13:48 today.');
      assert.deepEqual(await engine.scan(), []);
      const [item] = await engine.inbox();
      const read = await engine.api.feedback(owner, item.id, { action: 'read', revision: item.revision });
      await engine.api.response(owner, item.id, { action: 'protect', revision: read.revision });
      assert.deepEqual(
        await engine.scan(start + 17 * minute),
        [],
        'Protected alert fired outside its window',
      );

      const ids: string[] = [];
      for (const stage of ['failed', 'unavailable', 'accepted'] as const) {
        engine.transport = stage;
        const attempts = await engine.scan(start + (18 + 5 * ids.length) * minute);
        assert.equal(attempts.length, 1, stage);
        ids.push(attempts[0].id);
        const refreshed = await engine.api.get(owner, item.id);
        assert.equal(refreshed.delivery?.stage, stage);
        assert.equal(refreshed.delivery?.attempts, ids.length);
        assert.equal(
          refreshed.delivery?.acknowledged,
          false,
          'Provider status incorrectly acknowledged an alert',
        );
        assert.equal(
          refreshed.delivery?.events.some((event) => event.stage === 'received'),
          false,
        );
        assert.deepEqual(await engine.scan(engine.now + minute), [], 'Retried too soon');
      }
      assert.equal(new Set(ids).size, ids.length);
      const [phone, desktop] = await Promise.all([
        engine.api.get(owner, item.id),
        engine.api.get(owner, item.id),
      ]);
      const received = { revision: phone.revision, action: 'received' as const, notificationId: ids[2] };
      await assert.rejects(engine.api.response(owner, item.id, { ...received, notificationId: ids[1] }), {
        statusCode: 409,
      });
      await Promise.all([
        engine.api.response(owner, phone.id, received),
        engine.api.response(owner, desktop.id, received),
      ]);
      const current = await engine.api.get(owner, item.id);
      assert.equal(current.delivery?.stage, 'received');
      assert.equal(current.delivery?.events.filter((e) => e.stage === 'received').length, 1);
      await engine.api.response(owner, desktop.id, { revision: desktop.revision, action: 'acknowledge' });
      await assert.rejects(engine.api.response(owner, phone.id, received), { statusCode: 409 });
      assert.equal((await engine.api.get(owner, phone.id)).delivery?.stage, 'acknowledged');
      assert.deepEqual(await engine.scan(start + 34 * minute), [], 'An old device restarted escalation');
      return {
        expected: 3,
        notices: ids.length,
        failedPush: 1,
        offline: 1,
        providerAccepted: 1,
        deviceReceipts: 1,
        heldAfterAcknowledgment: 1,
      };
    },
  );
}

export function deliberateHolds() {
  return replay(
    {
      rules: {
        criticalCategories: ['commitment'],
        allowBusy: true,
        criticalQuiet: true,
        bypassCooldown: true,
      },
      preferences: { focusUntil: iso(start + 7 * minute), level: 'balanced' },
    },
    async (engine) => {
      engine.promise('garden', 'I must water the seedlings at 13:27 today.');
      assert.deepEqual(await engine.scan(), [], 'Critical exceptions bypassed focus');
      assert.equal((await engine.inbox()).length, 1);
      engine.busy = true;
      const resumed = await engine.scan(start + 7 * minute);
      assert.equal(resumed.length, 1, 'Opted-in busy exception ignored after focus ended');
      return { expected: 1, delivered: resumed.length, heldDuringFocus: 1 };
    },
  );
}
