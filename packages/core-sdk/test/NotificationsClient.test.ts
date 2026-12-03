import assert from 'node:assert/strict';
import test from 'node:test';
import { NotificationsClient } from '../src/clients/NotificationsClient.js';
import type { NotificationPushConfig } from '../src/models/notifications/index.js';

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
