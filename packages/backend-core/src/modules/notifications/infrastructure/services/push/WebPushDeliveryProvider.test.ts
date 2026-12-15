import { expect } from 'chai';
import sinon from 'sinon';
import webpush from 'web-push';
import type { ConfigService } from '@gaia-framework/config';
import type { LoggerService } from '../../../../../core/domain/ports/services/LoggerService.js';
import type { Notification, NotificationPushEndpoint } from '../../../domain/models/Notification.js';
import { WebPushDeliveryProvider } from './WebPushDeliveryProvider.js';

describe('WebPushDeliveryProvider', () => {
  it('reuses an opaque topic for retries while keeping distinct Insights separate', async () => {
    const config = {
      getOptionalBoolean: () => true,
      getOptionalString: () => undefined,
      getOptionalNumber: () => undefined,
    } as unknown as ConfigService;
    const provider = new WebPushDeliveryProvider(config, { warn: sinon.stub() } as unknown as LoggerService);
    const endpoint = { id: 'fixture', subscription: {} } as NotificationPushEndpoint;
    const first = {
      id: '9e301a2c-9b8c-4575-90d8-c1d5f4ee2dd1',
      type: 'insight.available',
      title: 'private subject',
      preview: 'private text',
      action: { type: 'open_insight', targetId: 'i-1', href: '/private' },
    } as Notification;
    const next = { ...first, id: '46cc1a9a-512b-4c81-ab88-4dc6a5d483a2' };
    const send = sinon.stub(webpush, 'sendNotification');
    try {
      send.onFirstCall().rejects({ statusCode: 503 });
      send.onSecondCall().resolves();
      send.onThirdCall().resolves();
      send.onCall(3).rejects({ statusCode: 410 });
      expect((await provider.deliver(endpoint, first)).outcome).to.equal('temporary_failure');
      expect((await provider.deliver(endpoint, first)).outcome).to.equal('delivered');
      expect((await provider.deliver(endpoint, next)).outcome).to.equal('delivered');
      expect((await provider.deliver(endpoint, next)).outcome).to.equal('permanent_failure');
      const topics = send.getCalls().map(call => call.args[2]?.topic);
      expect(topics[0]).to.match(/^[a-f0-9]{32}$/);
      expect(topics[0]).to.equal(topics[1]);
      expect(topics[1]).not.to.equal(topics[2]);
      expect(topics[2]).to.equal(topics[3]);
      const payload = String(send.firstCall.args[1]);
      expect(payload).not.to.contain('private');
      expect(JSON.parse(payload).data.url).to.equal('/insights/i-1');
    } finally {
      send.restore();
    }
  });
});
