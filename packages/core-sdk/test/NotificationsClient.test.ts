import assert from 'node:assert/strict';
import test from 'node:test';
import { NotificationsClient } from '../src/clients/NotificationsClient.js';
import { NOTIFICATION_PREFERENCE_CATEGORIES, type NotificationPushConfig } from '../src/models/notifications/index.js';

test('exposes watcher alert preferences and updates the requested channel', async () => {
  const client = new NotificationsClient({
    request: async (path, init) => {
      assert.equal(path, '/notifications/preferences');
      assert.equal(init?.method, 'PATCH');
      assert.deepEqual(JSON.parse(String(init.body)), { categories: { watchers: { toast: false } } });
      return Response.json({ categories: { watchers: { toast: false, push: false } } });
    },
  });

  assert.ok(NOTIFICATION_PREFERENCE_CATEGORIES.includes('watchers'));
  const result = await client.updateNotificationPreferences({ categories: { watchers: { toast: false } } });
  assert.deepEqual(result.categories.watchers, { toast: false, push: false });
});

test('reads push settings from older deployments and direct APNs deployments', async () => {
  const responses: NotificationPushConfig['apns'][] = [
    { enabled: false },
    { enabled: true },
    { enabled: true, teamId: 'QA', bundleId: 'org.example.app', environment: 'production' },
  ];
  for (const apns of responses) {
    const config: NotificationPushConfig = {
      supportedProviders: apns.enabled ? ['apns', 'fcm'] : ['fcm'],
      webPush: { enabled: false, serviceWorkerPath: '/push-sw.js' },
      apns,
      windows: { enabled: false, defaultNotificationType: 'toast' },
      fcm: { enabled: true },
    };
    const client = new NotificationsClient({
      request: async (path, init, token) => {
        assert.equal(path, '/notifications/push/config');
        assert.equal(init?.method, 'GET');
        assert.equal(token, 'test-session');
        return Response.json(config);
      },
    });
    assert.deepEqual(await client.getPushConfig('test-session'), config);
  }
});
