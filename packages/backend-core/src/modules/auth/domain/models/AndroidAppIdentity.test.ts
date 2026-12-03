import { expect } from 'chai';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import {
  ANDROID_APP_LINK_RELATIONS,
  createAndroidDigitalAssetLinks,
  createAndroidWebAuthnOrigins,
} from './AndroidAppIdentity.js';

const FINGERPRINT = '4E:29:B0:30:49:E8:A4:A6:80:1B:11:DA:20:B4:4C:96:13:D7:59:2D:88:71:AD:B0:27:E9:83:73:F3:D6:73:88';

describe('AndroidAppIdentity', () => {
  let config: sinon.SinonStubbedInstance<ConfigService>;

  beforeEach(() => {
    config = sinon.createStubInstance(ConfigService);
  });

  afterEach(() => sinon.restore());

  it('creates Digital Asset Links for every configured package and certificate', () => {
    config.getOptionalStringArray.callsFake(configPath => {
      const key = typeof configPath === 'string' ? configPath : configPath.join('.');

      return key === 'auth.clients.mobile.android.packageNames'
        ? ['com.gaiaframework.gaia', 'com.gaiaframework.gaia.debug']
        : [FINGERPRINT];
    });

    expect(createAndroidDigitalAssetLinks(config)).to.deep.equal([
      {
        relation: ANDROID_APP_LINK_RELATIONS,
        target: {
          namespace: 'android_app',
          package_name: 'com.gaiaframework.gaia',
          sha256_cert_fingerprints: [FINGERPRINT],
        },
      },
      {
        relation: ANDROID_APP_LINK_RELATIONS,
        target: {
          namespace: 'android_app',
          package_name: 'com.gaiaframework.gaia.debug',
          sha256_cert_fingerprints: [FINGERPRINT],
        },
      },
    ]);
  });

  it('derives the Credential Manager WebAuthn origin from the certificate digest', () => {
    config.getOptionalStringArray.callsFake(configPath => {
      const key = typeof configPath === 'string' ? configPath : configPath.join('.');

      return key === 'auth.clients.mobile.android.packageNames'
        ? ['com.gaiaframework.gaia']
        : [FINGERPRINT];
    });

    expect(createAndroidWebAuthnOrigins(config)).to.deep.equal([
      'android:apk-key-hash:TimwMEnopKaAGxHaILRMlhPXWS2Ica2wJ-mDc_PWc4g',
    ]);
  });

  it('returns no association when Android identity is not configured', () => {
    config.getOptionalStringArray.returns([]);
    expect(createAndroidDigitalAssetLinks(config)).to.be.null;
    expect(createAndroidWebAuthnOrigins(config)).to.deep.equal([]);
  });

  it('rejects partial or malformed Android identities', () => {
    config.getOptionalStringArray.callsFake(configPath => {
      const key = typeof configPath === 'string' ? configPath : configPath.join('.');

      return key === 'auth.clients.mobile.android.packageNames'
        ? ['com.gaiaframework.gaia']
        : [];
    });
    expect(() => createAndroidDigitalAssetLinks(config)).to.throw('requires both');

    config.getOptionalStringArray.callsFake(configPath => {
      const key = typeof configPath === 'string' ? configPath : configPath.join('.');

      return key === 'auth.clients.mobile.android.packageNames'
        ? ['not-a-package']
        : [FINGERPRINT];
    });
    expect(() => createAndroidDigitalAssetLinks(config)).to.throw('Invalid Android package');
  });
});
