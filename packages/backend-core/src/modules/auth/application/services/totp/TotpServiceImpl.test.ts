import { expect } from 'chai';
import sinon from 'sinon';
import * as OTPAuth from 'otpauth';
import { ConfigService } from '@gaia-framework/config';
import { TotpServiceImpl } from './TotpServiceImpl.js';

describe('TotpServiceImpl', () => {
  let configServiceStub: sinon.SinonStubbedInstance<ConfigService>;
  let service: TotpServiceImpl;
  let clock: sinon.SinonFakeTimers;

  beforeEach(() => {
    clock = sinon.useFakeTimers(new Date('2026-04-02T12:00:00.000Z'));
    configServiceStub = sinon.createStubInstance(ConfigService);
    configServiceStub.getOptionalString.callsFake((key) => {
      if (key === 'auth.totp.issuer') {
        return 'GAIA';
      }
      if (key === 'auth.totp.secretEncryptionKey') {
        return 'test-secret-encryption-key';
      }
      return undefined;
    });
    configServiceStub.getOptional.callsFake((key) => {
      if (key === 'auth.totp.algorithm') {
        return 'SHA1';
      }
      return undefined;
    });
    configServiceStub.getOptionalNumber.callsFake((key) => {
      if (key === 'auth.totp.digits') {
        return 6;
      }
      if (key === 'auth.totp.periodSeconds') {
        return 30;
      }
      return undefined;
    });
    service = new TotpServiceImpl(configServiceStub);
  });

  afterEach(() => {
    clock.restore();
    sinon.restore();
  });

  it('generates enrollment details with an otpauth URI for authenticator apps and manual setup', () => {
    const enrollment = service.generateEnrollment('user@example.com');

    expect(enrollment.issuer).to.equal('GAIA');
    expect(enrollment.accountName).to.equal('user@example.com');
    expect(enrollment.secret).to.match(/^[A-Z2-7]+$/);
    expect(enrollment.otpauthUri).to.contain('otpauth://totp/');
    expect(enrollment.otpauthUri).to.contain('issuer=GAIA');
  });

  it('verifies a valid current authenticator app code', () => {
    const enrollment = service.generateEnrollment('user@example.com');
    const totp = new OTPAuth.TOTP({
      issuer: enrollment.issuer,
      label: enrollment.accountName,
      algorithm: enrollment.algorithm,
      digits: enrollment.digits,
      period: enrollment.periodSeconds,
      secret: enrollment.secret,
    });
    const code = totp.generate();

    expect(service.verifyCode(enrollment.secret, code)).to.equal(true);
    expect(service.verifyCode(enrollment.secret, '000000')).to.equal(false);
  });

  it('encrypts and decrypts secrets round-trip', () => {
    const encrypted = service.encryptSecret('BASE32SECRET');

    expect(encrypted.split('.')).to.have.length(3);
    expect(service.decryptSecret(encrypted)).to.equal('BASE32SECRET');
  });

  it('rejects malformed encrypted secret payloads', () => {
    expect(() => service.decryptSecret('invalid')).to.throw('Invalid TOTP secret payload');
  });

  it('rejects shortened authentication tags without changing full-length secret compatibility', () => {
    const encrypted = service.encryptSecret('BASE32SECRET');
    const [iv, tag, payload] = encrypted.split('.');
    expect(service.decryptSecret(encrypted)).to.equal('BASE32SECRET');
    for (const length of [4, 8, 12, 13, 14, 15]) {
      const shortened = Buffer.from(tag, 'base64').subarray(0, length).toString('base64');
      expect(() => service.decryptSecret(`${iv}.${shortened}.${payload}`)).to.throw(TypeError);
    }
  });

  it('normalizes user-entered codes and backup codes', async () => {
    expect(service.normalizeCode(' abcd-1234 ')).to.equal('ABCD1234');

    const hash = await service.hashBackupCode('abcd-1234');
    expect(await service.verifyBackupCode('ABCD1234', hash)).to.equal(true);
    expect(await service.verifyBackupCode('WXYZ9999', hash)).to.equal(false);
  });

  it('fails closed when the TOTP secret encryption key is missing', () => {
    configServiceStub.getOptionalString.withArgs('auth.totp.secretEncryptionKey').returns(undefined);

    expect(() => service.encryptSecret('BASE32SECRET')).to.throw('TOTP secret encryption key is not configured');
  });
});
