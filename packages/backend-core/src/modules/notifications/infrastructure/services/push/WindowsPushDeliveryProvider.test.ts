import { expect } from 'chai';
import sinon from 'sinon';
import type { ConfigService } from '@gaia-framework/config';
import type { LoggerService } from '../../../../../core/domain/ports/services/LoggerService.js';
import type { Notification, NotificationPushEndpoint } from '../../../domain/models/Notification.js';
import { WindowsPushDeliveryProvider } from './WindowsPushDeliveryProvider.js';

const buildNotification = (): Notification => ({
  id: 'notification-1',
  userId: 'user-1',
  type: 'scheduled_task.completed',
  title: 'Task completed',
  preview: 'The scheduled task completed successfully.',
  body: 'The scheduled task completed successfully.',
  priority: 'normal',
  read: false,
  archived: false,
  action: null,
  sourceType: null,
  sourceId: null,
  metadata: null,
  createdAt: new Date('2026-04-17T00:00:00.000Z'),
  updatedAt: new Date('2026-04-17T00:00:00.000Z'),
  readAt: null,
  archivedAt: null,
});

const buildEndpoint = (): NotificationPushEndpoint => ({
  id: 'endpoint-1',
  userId: 'user-1',
  provider: 'windows_push',
  deviceType: 'desktop',
  deviceId: 'desktop-1',
  address: 'https://dm3p.notify.windows.com/?token=abc123',
  subscription: {
    channelUri: 'https://dm3p.notify.windows.com/?token=abc123',
  },
  userAgent: 'winui-test',
  metadata: null,
  status: 'active',
  failureCount: 0,
  createdAt: new Date('2026-04-17T00:00:00.000Z'),
  updatedAt: new Date('2026-04-17T00:00:00.000Z'),
  lastSeenAt: new Date('2026-04-17T00:00:00.000Z'),
  lastDeliveredAt: null,
  lastFailureAt: null,
  lastFailureReason: null,
});

const buildConfigService = (): ConfigService => ({
  getOptionalBoolean: (path: string) => path === 'notifications.push.windows.enabled' ? true : undefined,
  getOptionalString: (path: string) => {
    switch (path) {
      case 'notifications.push.windows.tenantId':
        return 'tenant-123';
      case 'notifications.push.windows.clientId':
        return 'client-123';
      case 'notifications.push.windows.clientSecret':
        return 'secret-123';
      case 'notifications.push.windows.defaultNotificationType':
        return 'toast';
      default:
        return undefined;
    }
  },
  getOptionalNumber: (path: string) => path === 'notifications.push.windows.ttlSeconds' ? 60 : undefined,
} as ConfigService);

const buildLoggerService = (): LoggerService => ({
  info: sinon.stub(),
  warn: sinon.stub(),
  error: sinon.stub(),
  debug: sinon.stub(),
} as unknown as LoggerService);

describe('WindowsPushDeliveryProvider', () => {
  it('requests an Azure AD token and sends a toast notification through WNS', async () => {
    const fetchStub = sinon.stub(globalThis, 'fetch');
    fetchStub.onFirstCall().resolves(new Response(JSON.stringify({ access_token: 'access-token', expires_in: 3600 }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));
    fetchStub.onSecondCall().resolves(new Response('', {
      status: 200,
      headers: { 'X-WNS-Status': 'received' },
    }));

    const provider = new WindowsPushDeliveryProvider(buildConfigService(), buildLoggerService());
    const result = await provider.deliver(buildEndpoint(), buildNotification());

    expect(result.outcome).to.equal('delivered');
    expect(fetchStub.callCount).to.equal(2);

    const tokenRequest = fetchStub.firstCall.args;
    expect(tokenRequest[0]).to.equal('https://login.microsoftonline.com/tenant-123/oauth2/v2.0/token');

    const notificationRequest = fetchStub.secondCall.args;
    expect(notificationRequest[0]).to.equal('https://dm3p.notify.windows.com/?token=abc123');
    expect((notificationRequest[1] as RequestInit).headers).to.deep.include({
      Authorization: 'Bearer access-token',
      'Content-Type': 'text/xml',
      'X-WNS-Type': 'wns/toast',
    });
    expect(String((notificationRequest[1] as RequestInit).body)).to.contain('<toast');

    fetchStub.restore();
  });

  it('routes only opted-in WinUI Insights and assignments through client verification even with a toast default', async () => {
    const send = sinon.stub(globalThis, 'fetch');
    try {
      send.onFirstCall().resolves(new Response(JSON.stringify({ access_token: 'test', expires_in: 3600 })));
      send.resolves(new Response('', { headers: { 'X-WNS-Status': 'received' } }));
      const provider = new WindowsPushDeliveryProvider(buildConfigService(), buildLoggerService());
      const metadata = { notificationType: 'toast', platform: 'winui', insightNotificationType: 'raw' };
      const endpoint = { ...buildEndpoint(), metadata };
      const notification = {
        ...buildNotification(),
        id: '2ac41485-9cdf-4d41-958b-c726972f209a',
        type: 'insight.available',
        title: 'private evidence',
        body: 'private statement',
      };
      expect((await provider.deliver(endpoint, notification)).outcome).to.equal('delivered');
      const raw = send.secondCall.args[1];
      expect(raw?.headers).to.deep.include({
        'Content-Type': 'application/octet-stream',
        'X-WNS-Type': 'wns/raw',
        'X-WNS-Cache-Policy': 'no-cache',
      });
      expect(JSON.parse(String(raw?.body)).data).to.deep.include({
        notificationId: notification.id,
        notificationType: notification.type,
      });
      expect(String(raw?.body)).not.to.contain('private');

      const assignmentId = '4af6e9a2-30b9-4a4f-be36-c21476b1aaa5';
      const activity = {
        ...notification,
        type: 'activity.updated',
        action: { type: 'open_activity' as const, targetId: assignmentId, href: '/private' },
      };
      const upgraded = { ...endpoint, metadata: { ...metadata, activityNotificationType: 'raw' } };
      await provider.deliver(upgraded, activity);
      const verified = send.thirdCall.args[1];
      expect(verified?.headers).to.deep.include({ 'X-WNS-Type': 'wns/raw' });
      expect(JSON.parse(String(verified?.body)).data.url).to.equal('/activity/' + assignmentId);
      expect(String(verified?.body)).not.to.contain('private');

      await provider.deliver(endpoint, activity);
      expect(String(send.getCall(3).args[1]?.body)).to.contain('/activity/' + assignmentId);
      await provider.deliver(endpoint, buildNotification());
      await provider.deliver({ ...endpoint, metadata: { ...metadata, platform: 'other' } }, notification);
      const legacy = { ...endpoint, metadata: { platform: 'winui', notificationType: 'toast' } };
      await provider.deliver(legacy, notification);
      expect(send.callCount).to.equal(7);
      for (const call of send.getCalls().slice(3)) {
        expect(call.args[1]?.headers).to.deep.include({ 'X-WNS-Type': 'wns/toast' });
      }
    } finally {
      send.restore();
    }
  });

  it('sends only an opaque launch target and generic content in an Insights toast', async () => {
    const send = sinon.stub(globalThis, 'fetch');
    try {
      send.onFirstCall().resolves(new Response(JSON.stringify({ access_token: 'test', expires_in: 3600 })));
      send.onSecondCall().resolves(new Response('', { headers: { 'X-WNS-Status': 'received' } }));
      const provider = new WindowsPushDeliveryProvider(buildConfigService(), buildLoggerService());
      const result = await provider.deliver(buildEndpoint(), {
        ...buildNotification(),
        type: 'insight.available',
        title: 'private title',
        body: 'private body',
        action: { type: 'open_insight', targetId: 'i-1', href: '/private' },
      });
      expect(result.outcome).to.equal('delivered');
      const toast = String(send.secondCall.args[1]?.body);
      expect(toast).to.contain('/insights/i-1');
      expect(toast).to.contain('GAIA Insights');
      expect(toast).not.to.contain('private');
    } finally {
      send.restore();
    }
  });

  it('sends raw notifications when the endpoint requests raw delivery and marks expired channels as permanent failures', async () => {
    const fetchStub = sinon.stub(globalThis, 'fetch');
    fetchStub.onFirstCall().resolves(new Response(JSON.stringify({ access_token: 'access-token', expires_in: 3600 }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));
    fetchStub.onSecondCall().resolves(new Response('', {
      status: 410,
      headers: { 'X-WNS-Error-Description': 'Channel expired' },
    }));

    const provider = new WindowsPushDeliveryProvider(buildConfigService(), buildLoggerService());
    const endpoint = buildEndpoint();
    endpoint.subscription = {
      channelUri: 'https://dm3p.notify.windows.com/?token=abc123',
      notificationType: 'raw',
    };

    const result = await provider.deliver(endpoint, buildNotification());

    expect(result.outcome).to.equal('permanent_failure');
    expect(result.reason).to.equal('WNS channel is no longer valid (410)');
    expect(fetchStub.callCount).to.equal(2);
    expect((fetchStub.secondCall.args[1] as RequestInit).headers).to.deep.include({
      Authorization: 'Bearer access-token',
      'Content-Type': 'application/octet-stream',
      'X-WNS-Type': 'wns/raw',
    });

    fetchStub.restore();
  });
});
