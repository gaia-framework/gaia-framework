import { expect } from 'chai';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import type { NotificationPushEndpointRepository } from '../../../domain/ports/repositories/NotificationPushEndpointRepository.js';
import { NotificationPushEndpointAppServiceImpl } from './NotificationPushEndpointAppServiceImpl.js';

describe('NotificationPushEndpointAppServiceImpl', () => {
  afterEach(() => sinon.restore());

  it('advertises FCM only when it is enabled', async () => {
    const repository = { upsert: sinon.stub() } as unknown as NotificationPushEndpointRepository;
    const config = sinon.createStubInstance(ConfigService);
    config.getOptionalBoolean.withArgs('notifications.push.fcm.enabled').returns(true);
    const service = new NotificationPushEndpointAppServiceImpl(repository, config);

    const result = await service.getPushConfig();

    expect(result.supportedProviders).to.include('fcm');
    expect(result.fcm).to.deep.equal({ enabled: true });
  });

  for (const sandbox of [true, false]) {
    it(`advertises only the public direct APNs settings (sandbox=${sandbox})`, async () => {
      const repository = { upsert: sinon.stub() } as unknown as NotificationPushEndpointRepository;
      const config = sinon.createStubInstance(ConfigService);
      const prefix = 'notifications.push.apns';
      config.getOptionalBoolean.withArgs(`${prefix}.enabled`).returns(true);
      config.getOptionalBoolean.withArgs(`${prefix}.useSandbox`).returns(sandbox);
      for (const [name, value] of Object.entries({ teamId: 'QA', bundleId: 'org.example.app', keyId: 'id' })) {
        config.getOptionalString.withArgs(`${prefix}.${name}`).returns(value);
      }
      const service = new NotificationPushEndpointAppServiceImpl(repository, config);
      const incomplete = await service.getPushConfig();
      expect(incomplete.apns).to.deep.equal({ enabled: false });
      expect(incomplete.supportedProviders).not.to.include('apns');
      config.getOptionalString.withArgs(`${prefix}.privateKey`).returns('private');
      const ready = await service.getPushConfig();
      expect(ready.supportedProviders).to.include('apns');
      expect(ready.apns).to.deep.equal({
        enabled: true, teamId: 'QA', bundleId: 'org.example.app', environment: sandbox ? 'sandbox' : 'production',
      });
    });
  }

  it('requires FCM endpoints to use Android and a bounded registration token', () => {
    const repository = { upsert: sinon.stub() } as unknown as NotificationPushEndpointRepository;
    const service = new NotificationPushEndpointAppServiceImpl(repository, sinon.createStubInstance(ConfigService));

    expect(() => service.registerEndpoint({
      userId: 'user-1',
      provider: 'fcm',
      deviceType: 'ios',
      deviceId: 'device-1',
      address: 'short',
      subscription: {},
    })).to.throw('Invalid Android FCM endpoint');
    sinon.assert.notCalled(repository.upsert as sinon.SinonStub);
  });
});
