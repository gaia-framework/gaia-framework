import { generateKeyPairSync, verify } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { IncomingHttpHeaders } from 'node:http2';
import { expect } from 'chai';
import sinon from 'sinon';
import type { ConfigService } from '@gaia-framework/config';
import type { LoggerService } from '../../../../../core/domain/ports/services/LoggerService.js';
import type { Notification, NotificationPushEndpoint } from '../../../domain/models/Notification.js';
import { ApnsPushDeliveryProvider } from './ApnsPushDeliveryProvider.js';

class FakeRequest extends EventEmitter {
  constructor(
    private readonly responseHeaders: IncomingHttpHeaders,
    private readonly responseBody: string,
    private readonly requestError?: Error,
  ) {
    super();
  }

  setEncoding(_encoding: BufferEncoding): void {}

  end(_payload?: string): void {
    queueMicrotask(() => {
      if (this.requestError) {
        this.emit('error', this.requestError);
        return;
      }

      this.emit('response', this.responseHeaders);
      if (this.responseBody) {
        this.emit('data', this.responseBody);
      }
      this.emit('end');
    });
  }
}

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
  metadata: { route: '/notifications/1' },
  createdAt: new Date('2026-04-17T00:00:00.000Z'),
  updatedAt: new Date('2026-04-17T00:00:00.000Z'),
  readAt: null,
  archivedAt: null,
});

const buildEndpoint = (): NotificationPushEndpoint => ({
  id: 'endpoint-1',
  userId: 'user-1',
  provider: 'apns',
  deviceType: 'ios',
  deviceId: 'iphone-1',
  address: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  subscription: {},
  userAgent: 'ios-test',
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

const buildConfigService = (overrides: Partial<Record<string, boolean | number | string | undefined>> = {}): ConfigService => ({
  getOptionalBoolean: (path: string) => {
    if (path in overrides) {
      return overrides[path] as boolean | undefined;
    }

    switch (path) {
      case 'notifications.push.apns.enabled':
        return true;
      case 'notifications.push.apns.useSandbox':
        return true;
      default:
        return undefined;
    }
  },
  getOptionalNumber: (path: string) => {
    if (path in overrides) {
      return overrides[path] as number | undefined;
    }

    return undefined;
  },
  getOptionalString: (path: string) => {
    if (path in overrides) {
      return overrides[path] as string | undefined;
    }

    switch (path) {
      case 'notifications.push.apns.teamId':
        return 'ABCDE12345';
      case 'notifications.push.apns.keyId':
        return 'KEY1234567';
      case 'notifications.push.apns.bundleId':
        return 'com.example.gaia';
      case 'notifications.push.apns.privateKey':
        return '-----BEGIN PRIVATE KEY-----\\nabc123\\n-----END PRIVATE KEY-----';
      default:
        return undefined;
    }
  },
} as ConfigService);

const buildLoggerService = () => ({
  info: sinon.stub(),
  warn: sinon.stub(),
  error: sinon.stub(),
  debug: sinon.stub(),
}) as unknown as sinon.SinonStubbedInstance<LoggerService>;

describe('ApnsPushDeliveryProvider', () => {
  afterEach(() => {
    sinon.restore();
  });

  it('logs and returns a temporary failure when APNs config is incomplete', async () => {
    const loggerService = buildLoggerService();
    const provider = new ApnsPushDeliveryProvider(buildConfigService({ 'notifications.push.apns.privateKey': '' }), loggerService);

    const result = await provider.deliver(buildEndpoint(), buildNotification());

    expect(result).to.deep.equal({ outcome: 'temporary_failure', reason: 'APNs configuration incomplete' });
    expect(loggerService.warn.calledOnce).to.equal(true);
    expect(loggerService.warn.firstCall.args[0]).to.equal('[ApnsPushDeliveryProvider] Cannot deliver because APNs configuration is incomplete');
  });

  it('logs send and success details when APNs accepts the notification', async () => {
    const loggerService = buildLoggerService();
    const client = {
      request: sinon.stub().returns(new FakeRequest({ ':status': '200', 'apns-id': 'apns-123' }, '')),
      close: sinon.stub(),
      on: sinon.stub(),
    };

    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const connect = sinon.stub().returns(client);
    const provider = new ApnsPushDeliveryProvider(
      buildConfigService({ 'notifications.push.apns.privateKey': privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() }),
      loggerService,
      connect,
    );
    const notification = { ...buildNotification(), type: 'watcher.match' };
    const result = await provider.deliver(buildEndpoint(), notification);

    expect(result).to.deep.equal({ outcome: 'delivered' });
    expect(connect.firstCall.args[0]).to.equal('https://api.sandbox.push.apple.com');
    const headers = client.request.firstCall.args[0];
    expect(headers['apns-topic']).to.equal('com.example.gaia');
    expect(headers['apns-collapse-id']).to.equal(notification.id);
    const [header, payload, signature] = headers.authorization.slice('bearer '.length).split('.');
    const rawSignature = Buffer.from(signature, 'base64url');
    expect(rawSignature).to.have.length(64);
    expect(verify('sha256', Buffer.from(`${header}.${payload}`), {
      key: publicKey, dsaEncoding: 'ieee-p1363',
    }, rawSignature)).to.equal(true);
    expect(loggerService.info.firstCall.args[0]).to.equal('[ApnsPushDeliveryProvider] Sending APNs notification');
    expect(loggerService.info.secondCall.args[0]).to.equal('[ApnsPushDeliveryProvider] APNs notification delivered');
    expect(client.close.calledOnce).to.equal(true);
  });

  for (const [type, action, targetId, path] of [
    ['insight.available', 'open_insight', 'i-1', '/insights/'],
    ['activity.updated', 'open_activity', '4af6e9a2-30b9-4a4f-be36-c21476b1aaa5', '/activity/'],
  ] as const) {
    it('sends a private ' + type + ' with an independent collapse ID through APNs', async () => {
      const request = new FakeRequest({ ':status': '200' }, '');
      const end = sinon.spy(request, 'end');
      const client = { request: sinon.stub().returns(request), close: sinon.stub(), on: sinon.stub() };
      const provider = new ApnsPushDeliveryProvider(
        buildConfigService(), buildLoggerService(), sinon.stub().returns(client), () => 'test-jwt',
      );
      const result = await provider.deliver(buildEndpoint(), {
        ...buildNotification(),
        type,
        action: { type: action, targetId, href: '/private' },
        title: 'private title',
        body: 'private body',
      });

      expect(result.outcome).to.equal('delivered');
      expect(client.request.firstCall.args[0]['apns-collapse-id']).to.equal('notification-1');
      const body = String(end.firstCall.args[0]);
      expect(body).not.to.contain('private');
      expect(JSON.parse(body).data).to.deep.equal({ notificationId: 'notification-1', notificationType: type, url: path + targetId });
    });
  }

  it('logs APNs rejection details and returns a permanent failure for bad device tokens', async () => {
    const loggerService = buildLoggerService();
    const client = {
      request: sinon.stub().returns(new FakeRequest(
        { ':status': '400', 'apns-id': 'apns-456' },
        '{"reason":"BadDeviceToken"}',
      )),
      close: sinon.stub(),
      on: sinon.stub(),
    };

    const provider = new ApnsPushDeliveryProvider(
      buildConfigService(),
      loggerService,
      () => client as any,
      () => 'test-jwt',
    );
    const result = await provider.deliver(buildEndpoint(), buildNotification());

    expect(result).to.deep.equal({
      outcome: 'permanent_failure',
      reason: 'APNs BadDeviceToken',
    });
    expect(loggerService.warn.calledOnce).to.equal(true);
    expect(loggerService.warn.firstCall.args[0]).to.equal('[ApnsPushDeliveryProvider] APNs rejected notification');
    expect(loggerService.warn.firstCall.args[1]).to.deep.include({
      status: 400,
      apnsId: 'apns-456',
      providerCode: 'BadDeviceToken',
    });
    expect(JSON.stringify(loggerService.warn.firstCall.args)).not.to.include('responseBody');
    expect(client.close.calledOnce).to.equal(true);
  });
});
