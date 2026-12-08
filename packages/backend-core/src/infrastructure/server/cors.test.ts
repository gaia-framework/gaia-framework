import { expect } from 'chai';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import type { LoggerService } from '../../core/domain/ports/services/LoggerService.js';
import { createCorsOptions, isGoogleIdentityRedirectPost } from './cors.js';
import { AppError } from '../../shared/types/errorTypes.js';

describe('createCorsOptions', () => {
  it('allows the session, passkey, and workflow revision headers required by browser clients', () => {
    const logger = {
      info: () => undefined,
      debug: () => undefined,
      warn: () => undefined,
      error: () => undefined,
    } satisfies LoggerService;
    const configService = sinon.createStubInstance(ConfigService);
    configService.getOptionalString.returns(undefined);
    configService.getOptionalStringArray.returns(undefined);

    const options = createCorsOptions(logger, configService);

    expect(options.allowedHeaders).to.include('X-GAIA-Client');
    expect(options.allowedHeaders).not.to.include('X-GAIA-Capabilities');
    expect(options.allowedHeaders).to.include('X-GAIA-CSRF');
    expect(options.allowedHeaders).to.include('Idempotency-Key');
    expect(options.allowedHeaders).to.include('If-Match');
    expect(options.allowedHeaders).to.include('X-Passkey-Verification-Token');
  });

  it('rejects untrusted origins with a sanitized forbidden error', () => {
    const logger = {
      info: () => undefined,
      debug: () => undefined,
      warn: () => undefined,
      error: () => undefined,
    } satisfies LoggerService;
    const configService = sinon.createStubInstance(ConfigService);
    configService.getOptionalString.withArgs('frontendBaseUrl').returns('https://chat.example.com');
    configService.getOptionalStringArray.returns(undefined);
    const options = createCorsOptions(logger, configService);
    let rejection: unknown;

    options.origin?.('https://attacker.invalid', (error?: Error | null) => { rejection = error; });

    expect(rejection).to.be.instanceOf(AppError);
    expect((rejection as AppError).statusCode).to.equal(403);
    expect((rejection as AppError).code).to.equal('origin_not_allowed');
  });

  it('accepts equivalent configured HTTP origins with paths or trailing slashes', () => {
    const logger = {
      info: () => undefined,
      debug: () => undefined,
      warn: () => undefined,
      error: () => undefined,
    } satisfies LoggerService;
    const configService = sinon.createStubInstance(ConfigService);
    configService.getOptionalString.withArgs('apiBaseUrl').returns('https://api.example.com/v1');
    configService.getOptionalString.withArgs('frontendBaseUrl').returns('https://chat.example.com/');
    configService.getOptionalStringArray.returns(undefined);
    const options = createCorsOptions(logger, configService);
    let apiAccepted = false;
    let frontendAccepted = false;

    options.origin?.('https://api.example.com', (error?: Error | null) => { apiAccepted = !error; });
    options.origin?.('https://chat.example.com', (error?: Error | null) => { frontendAccepted = !error; });

    expect(apiAccepted).to.equal(true);
    expect(frontendAccepted).to.equal(true);
  });

  it('recognizes only the exact Google Identity redirect POST for the CORS bypass', () => {
    const configService = sinon.createStubInstance(ConfigService);
    configService.getOptionalString
      .withArgs('auth.providers.google.redirectUri')
      .returns('https://api.gaiaframework.com/v1/auth/google/redirect');
    const request = (method: string, path: string, origin: string) => ({
      method,
      path,
      get: (header: string) => header === 'Origin' ? origin : undefined,
    });

    expect(isGoogleIdentityRedirectPost(
      request('POST', '/v1/auth/google/redirect', 'https://accounts.google.com'),
      configService,
    )).to.equal(true);
    expect(isGoogleIdentityRedirectPost(
      request('POST', '/v1/auth/google/redirect', 'null'),
      configService,
    )).to.equal(true);
    expect(isGoogleIdentityRedirectPost(
      request('GET', '/v1/auth/google/redirect', 'https://accounts.google.com'),
      configService,
    )).to.equal(false);
    expect(isGoogleIdentityRedirectPost(
      request('POST', '/v1/auth/google/redirect/extra', 'https://accounts.google.com'),
      configService,
    )).to.equal(false);
    expect(isGoogleIdentityRedirectPost(
      request('POST', '/v1/auth/google/redirect', 'https://accounts.google.com.evil.test'),
      configService,
    )).to.equal(false);
  });
});
