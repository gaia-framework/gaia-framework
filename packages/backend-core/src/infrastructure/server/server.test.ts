import { expect } from 'chai';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { createAppleAppSiteAssociation } from './server.js';

describe('createAppleAppSiteAssociation', () => {
  let configService: sinon.SinonStubbedInstance<ConfigService>;

  beforeEach(() => {
    configService = sinon.createStubInstance(ConfigService);
  });

  afterEach(() => {
    sinon.restore();
  });

  it('builds the app-claimed iOS callback association from Apple auth config', () => {
    const values: Record<string, string> = {
      'auth.providers.apple.teamId': 'ABCDE12345',
      'auth.providers.apple.bundleId': 'com.example.gaia',
    };
    configService.getOptionalString.callsFake(configPath => {
      const key = typeof configPath === 'string' ? configPath : configPath.join('.');

      return values[key];
    });

    expect(createAppleAppSiteAssociation(configService)).to.deep.equal({
      webcredentials: {
        apps: ['ABCDE12345.com.example.gaia'],
      },
      applinks: {
        apps: [],
        details: [{
          appID: 'ABCDE12345.com.example.gaia',
          paths: [
            '/oauth/native/ios/callback',
            '/account-access/native/ios/callback',
          ],
        }],
      },
    });
  });

  it('falls back to APNS identity config', () => {
    const values: Record<string, string> = {
      'notifications.push.apns.teamId': 'ABCDE12345',
      'notifications.push.apns.bundleId': 'com.example.gaia',
    };
    configService.getOptionalString.callsFake(configPath => {
      const key = typeof configPath === 'string' ? configPath : configPath.join('.');

      return values[key];
    });

    expect(createAppleAppSiteAssociation(configService)?.applinks.details[0]).to.deep.equal({
      appID: 'ABCDE12345.com.example.gaia',
      paths: [
        '/oauth/native/ios/callback',
        '/account-access/native/ios/callback',
      ],
    });
  });

  it('returns null when no complete Apple identity is configured', () => {
    configService.getOptionalString.returns(undefined);
    expect(createAppleAppSiteAssociation(configService)).to.be.null;
  });
});
