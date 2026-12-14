import { expect } from 'chai';
import sinon from 'sinon';
import type { ConfigService } from '@gaia-framework/config';
import type { LoggerService } from '../../../../../core/domain/ports/services/LoggerService.js';
import type { Notification, NotificationPushEndpoint } from '../../../domain/models/Notification.js';
import type { FcmAccessTokenProvider } from './FcmAccessTokenProvider.js';
import { FcmPushDeliveryProvider } from './FcmPushDeliveryProvider.js';

const buildNotification = (): Notification => ({
  id: 'notification-1',
  userId: 'user-1',
  type: 'tool_approval.required',
  title: 'Approval needed',
  preview: 'A tool call needs approval.',
  body: null,
  priority: 'high',
  read: false,
  archived: false,
  action: { type: 'open_conversation', targetId: 'conversation-1' },
  sourceType: null,
  sourceId: null,
  metadata: null,
  createdAt: new Date('2026-08-23T00:00:00.000Z'),
  updatedAt: new Date('2026-08-23T00:00:00.000Z'),
  readAt: null,
  archivedAt: null,
});

const buildEndpoint = (): NotificationPushEndpoint => ({
  id: 'endpoint-1',
  userId: 'user-1',
  provider: 'fcm',
  deviceType: 'android',
  deviceId: 'android-1',
  address: 'fcm-registration-token-private',
  subscription: {},
  status: 'active',
  failureCount: 0,
  createdAt: new Date('2026-08-23T00:00:00.000Z'),
  updatedAt: new Date('2026-08-23T00:00:00.000Z'),
  lastSeenAt: new Date('2026-08-23T00:00:00.000Z'),
});

const buildConfig = (): ConfigService => ({
  getOptionalBoolean: (key: string) => key === 'notifications.push.fcm.enabled',
  getOptionalString: (key: string) => key === 'notifications.push.fcm.projectId'
    ? 'gaia-framework-development'
    : undefined,
  getOptionalNumber: (key: string) => ({
    'notifications.push.fcm.maxAttempts': 4,
    'notifications.push.fcm.ttlSeconds': 300,
    'notifications.push.fcm.retryBaseDelayMs': 100,
  })[key],
} as unknown as ConfigService);

const buildLogger = () => ({
  warn: sinon.stub(),
  info: sinon.stub(),
  debug: sinon.stub(),
  error: sinon.stub(),
} as unknown as LoggerService);

describe('FcmPushDeliveryProvider', () => {
  afterEach(() => sinon.restore());

  it('sends a data-only HTTP v1 message without logging the registration token', async () => {
    const logger = buildLogger();
    const accessTokens = { getAccessToken: sinon.stub().resolves('short-lived-access-token') };
    const fetchStub = sinon.stub().callsFake(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      expect(body.message.notification).to.be.undefined;
      expect(body.message.token).to.equal('fcm-registration-token-private');
      expect(body.message.data).to.deep.include({ schemaVersion: '1', conversationId: 'conversation-1' });
      expect(body.message.android.priority).to.equal('HIGH');
      return new Response(JSON.stringify({ name: 'projects/p/messages/1' }), { status: 200 });
    });
    const provider = new FcmPushDeliveryProvider(
      buildConfig(), logger, fetchStub as typeof fetch, accessTokens, sinon.stub().resolves(), () => 0,
    );

    expect(await provider.deliver(buildEndpoint(), buildNotification())).to.deep.equal({ outcome: 'delivered' });
    expect(JSON.stringify((logger.warn as sinon.SinonStub).args)).not.to.include('fcm-registration-token-private');
    expect(JSON.stringify((logger.warn as sinon.SinonStub).args)).not.to.include('short-lived-access-token');
  });

  it('wakes Android for user-visible conversation completions without elevating ordinary updates', async () => {
    const observedPriorities: string[] = [];
    const fetchStub = sinon.stub().callsFake(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      observedPriorities.push(body.message.android.priority);
      return new Response('{}', { status: 200 });
    });
    const provider = new FcmPushDeliveryProvider(
      buildConfig(), buildLogger(), fetchStub as typeof fetch,
      { getAccessToken: sinon.stub().resolves('token') }, sinon.stub().resolves(), () => 0,
    );

    await provider.deliver(
      buildEndpoint(),
      {
        ...buildNotification(),
        type: 'conversation_response.completed',
        priority: 'normal',
      },
    );
    await provider.deliver(
      buildEndpoint(),
      {
        ...buildNotification(),
        type: 'integration.connected',
        priority: 'normal',
      },
    );

    expect(observedPriorities).to.deep.equal(['HIGH', 'NORMAL']);
  });

  it('keeps independent watcher and insight alerts separate while offline', async () => {
    const messages: { data: { notificationId: string }; android: { collapse_key?: string } }[] = [];
    const send = sinon.stub().callsFake(async (_url: string, init: RequestInit) => {
      messages.push(JSON.parse(String(init.body)).message);
      return new Response('{}', { status: 200 });
    });
    const provider = new FcmPushDeliveryProvider(buildConfig(), buildLogger(), send as typeof fetch,
      { getAccessToken: sinon.stub().resolves('token') }, sinon.stub().resolves(), () => 0);
    for (const id of ['first', 'second']) {
      await provider.deliver(buildEndpoint(), { ...buildNotification(), id, type: 'watcher.match' });
      await provider.deliver(buildEndpoint(), { ...buildNotification(), id: 'insight-' + id, type: 'insight.available' });
    }
    expect(messages.map(message => message.data.notificationId)).to.deep.equal(['first', 'insight-first', 'second', 'insight-second']);
    expect(messages.every(message => message.android.collapse_key === undefined)).to.equal(true);
  });

  it('refreshes authentication once after 401 and succeeds', async () => {
    const accessTokens = { getAccessToken: sinon.stub().onFirstCall().resolves('old').onSecondCall().resolves('new') };
    const fetchStub = sinon.stub()
      .onFirstCall().resolves(new Response('{}', { status: 401 }))
      .onSecondCall().resolves(new Response('{}', { status: 200 }));
    const provider = new FcmPushDeliveryProvider(
      buildConfig(), buildLogger(), fetchStub as typeof fetch, accessTokens, sinon.stub().resolves(), () => 0,
    );

    expect(await provider.deliver(buildEndpoint(), buildNotification())).to.deep.equal({ outcome: 'delivered' });
    expect(accessTokens.getAccessToken.args.map(args => args[0])).to.deep.equal([false, true]);
  });

  it('disables an unregistered token without retrying or retaining the response body', async () => {
    const logger = buildLogger();
    const accessTokens: FcmAccessTokenProvider = { getAccessToken: sinon.stub().resolves('token') };
    const fetchStub = sinon.stub().resolves(new Response(JSON.stringify({
      error: {
        status: 'NOT_FOUND',
        message: 'sensitive provider response',
        details: [{ errorCode: 'UNREGISTERED' }],
      },
    }), { status: 404 }));
    const provider = new FcmPushDeliveryProvider(
      buildConfig(), logger, fetchStub as typeof fetch, accessTokens, sinon.stub().resolves(), () => 0,
    );

    expect(await provider.deliver(buildEndpoint(), buildNotification())).to.deep.equal({
      outcome: 'permanent_failure',
      reason: 'FCM UNREGISTERED',
    });
    sinon.assert.calledOnce(fetchStub);
    expect(JSON.stringify((logger.warn as sinon.SinonStub).args)).not.to.include('sensitive provider response');
  });

  it('honors bounded retry handling for temporary failures', async () => {
    const sleep = sinon.stub().resolves();
    const fetchStub = sinon.stub()
      .onFirstCall().resolves(new Response('{}', { status: 503, headers: { 'retry-after': '1' } }))
      .onSecondCall().resolves(new Response('{}', { status: 200 }));
    const provider = new FcmPushDeliveryProvider(
      buildConfig(), buildLogger(), fetchStub as typeof fetch,
      { getAccessToken: sinon.stub().resolves('token') }, sleep, () => 0,
    );

    expect(await provider.deliver(buildEndpoint(), buildNotification())).to.deep.equal({ outcome: 'delivered' });
    sinon.assert.calledOnceWithExactly(sleep, 1_000);
  });
});
