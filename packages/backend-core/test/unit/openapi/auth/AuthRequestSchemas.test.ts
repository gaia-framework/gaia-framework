import { expect } from 'chai';
import { z } from 'zod';
import type { HttpApiContract } from '../../../../src/shared/http/openapi/HttpApiContract.js';
import { authHttpContract } from '../../../../src/modules/auth/infrastructure/api/v1/routers/openapi/AuthRouter.openapi.js';
import { oauthHttpContract } from '../../../../src/modules/auth/infrastructure/api/v1/routers/openapi/OAuthRouter.openapi.js';
import * as auth from '../../../../src/modules/auth/infrastructure/api/v1/requests/AuthRequestSchemas.js';
import * as google from '../../../../src/modules/auth/infrastructure/api/v1/requests/GoogleAuthRequestSchemas.js';
import * as oauth from '../../../../src/modules/auth/infrastructure/api/v1/requests/OAuthRequestSchemas.js';
import { AppleNativeLinkRequestSchema } from '../../../../src/modules/auth/infrastructure/api/v1/requests/AppleNativeLinkRequestSchema.js';
import { WebSocketRenewalRequestSchema } from '../../../../src/modules/auth/infrastructure/api/v1/requests/WebSocketRenewalRequestSchema.js';

function bodySchema(contract: HttpApiContract, path: string, method: 'post' | 'delete' = 'post'): z.ZodType {
  const body = contract.paths[path]?.[method]?.requestBody;
  if (!body || !('content' in body)) throw new Error(`Missing body: ${method} ${path}`);
  const schema = Object.values(body.content)[0]?.schema;
  if (!(schema instanceof z.ZodType)) throw new Error(`Missing Zod schema: ${method} ${path}`);
  return schema;
}

describe('Shared auth request schemas', () => {
  const sharedAuthInputs: Array<[string, z.ZodType, ('post' | 'delete')?]> = [
    ['/google/challenges', google.GoogleChallengeRequestSchema],
    ['/google/complete', google.GoogleCompleteRequestSchema],
    ['/google/redirect', google.GoogleRedirectRequestSchema],
    ['/google/native-link/complete', google.GoogleNativeLinkRequestSchema],
    ['/google/hosted-link/complete', google.GoogleHostedLinkRequestSchema],
    ['/websocket/renewal', WebSocketRenewalRequestSchema],
    ['/self-service-verification/start', auth.StartSelfServiceVerificationRequestSchema],
    ['/self-service-verification/msentra/complete', auth.CompleteSelfServiceVerificationRequestSchema],
    ['/passkeys/login/start', auth.StartPasskeyLoginRequestSchema],
    ['/passkeys/step-up/start', auth.StartPasskeyStepUpRequestSchema],
    ['/totp/login/complete', auth.CompleteTotpLoginRequestSchema],
    ['/totp/enrollment/complete', auth.CompleteTotpEnrollmentRequestSchema],
    ['/totp/recovery-codes/regenerate', auth.RegenerateTotpRecoveryCodesRequestSchema],
    ['/totp/step-up/start', auth.StartTotpStepUpRequestSchema],
    ['/totp/step-up/complete', auth.CompleteTotpStepUpRequestSchema],
    ['/forgot-password', auth.ForgotPasswordRequestSchema],
  ];
  for (const [path, schema, method] of sharedAuthInputs) {
    it(`documents the live schema instance for ${method ?? 'post'} ${path}`, () => {
      expect(bodySchema(authHttpContract, path, method)).to.equal(schema);
    });
  }

  it('documents the same hosted action and optional nickname the server accepts', () => {
    const documented = bodySchema(authHttpContract, '/passkeys/account-access/actions');
    const input = {
      action: 'passkey_enrollment',
      redirectUri: 'com.gaiaframework.gaia:/account-access/callback',
    };
    for (const nickname of [undefined, '  Work laptop  ', '', ' ', 'x'.repeat(80), 'x'.repeat(81)]) {
      const request = { ...input, nickname };
      const parsed = auth.CreateHostedPasskeyAccountAccessRequestSchema.safeParse(request);
      const contract = documented.safeParse(request);
      expect(contract.success).to.equal(parsed.success);
      if (contract.success && parsed.success) expect(contract.data).to.deep.equal(parsed.data);
    }
  });

  it('documents TOTP verification as an optional header using the live validator', () => {
    const operation = authHttpContract.paths['/totp']?.delete;
    expect(operation?.requestBody).to.be.undefined;
    const header = operation?.parameters?.[0];
    expect(header).to.be.instanceOf(z.ZodType);
    const schema = header as z.ZodType;
    for (const value of [undefined, '', 'verification-proof']) {
      expect(schema.safeParse(value).success).to.equal(auth.DisableTotpRequestSchema.shape.passkeyVerificationToken.safeParse(value).success);
    }
    expect(schema.meta()?.param).to.include({ name: 'X-Passkey-Verification-Token', in: 'header', required: false });
  });

  const sharedOAuthInputs: Array<[string, z.ZodType]> = [
    ['/authorize/complete', oauth.AuthorizeRequestSchema],
    ['/token', oauth.TokenRequestSchema],
    ['/revoke', oauth.RevokeRequestSchema],
    ['/operation-authorizations', oauth.OperationAuthorizationRequestSchema],
    ['/operation-authorizations/{id}/complete', oauth.CompleteOperationAuthorizationSchema],
    ['/operation-authorizations/token', oauth.AuthorizationCodeTokenRequestSchema],
  ];
  for (const [path, schema] of sharedOAuthInputs) {
    it(`documents the live OAuth schema instance for ${path}`, () => {
      expect(bodySchema(oauthHttpContract, path)).to.equal(schema);
    });
  }

  it('preserves strict provider/token bounds, passthrough callbacks and nickname trimming', () => {
    const native = { linkToken: 'l'.repeat(32), credential: 'credential' };
    expect(google.GoogleNativeLinkRequestSchema.safeParse(native).success).to.equal(true);
    expect(google.GoogleNativeLinkRequestSchema.safeParse({ ...native, extra: true }).success).to.equal(false);
    expect(google.GoogleNativeLinkRequestSchema.safeParse({ ...native, linkToken: 'l'.repeat(31) }).success).to.equal(
      false,
    );
    expect(
      google.GoogleNativeLinkRequestSchema.safeParse({ ...native, credential: 'c'.repeat(16_385) }).success,
    ).to.equal(false);
    const redirect = { credential: 'credential', g_csrf_token: 'c'.repeat(16), state: 's'.repeat(65), extra: true };
    expect(google.GoogleRedirectRequestSchema.parse(redirect)).to.deep.equal(redirect);
    expect(auth.StartPasskeyEnrollmentRequestSchema.parse({ nickname: '  Laptop  ', extra: true })).to.deep.equal({
      nickname: 'Laptop',
    });
    expect(auth.StartPasskeyEnrollmentRequestSchema.safeParse({ nickname: '   ' }).success).to.equal(false);
    expect(
      AppleNativeLinkRequestSchema.parse({
        linkToken: 'l'.repeat(32),
        idToken: 'token',
        nonce: 'n'.repeat(32),
        name: '  Alex  ',
      }).name,
    ).to.equal('Alex');
    expect(WebSocketRenewalRequestSchema.safeParse({ challenge: 'c'.repeat(12_000) }).success).to.equal(true);
    expect(WebSocketRenewalRequestSchema.safeParse({ challenge: 'c'.repeat(12_001) }).success).to.equal(false);
    expect(WebSocketRenewalRequestSchema.safeParse({ challenge: 'c', extra: true }).success).to.equal(false);
  });

  it('preserves OAuth discriminants, unknown-field stripping and optional proof handling', () => {
    expect(
      oauth.TokenRequestSchema.parse({
        grant_type: 'refresh_token',
        client_id: 'gaia-cli',
        refresh_token: 'r',
        extra: true,
      }),
    ).to.deep.equal({
      grant_type: 'refresh_token',
      client_id: 'gaia-cli',
      refresh_token: 'r',
    });
    expect(
      oauth.TokenRequestSchema.safeParse({
        grant_type: 'authorization_code',
        client_id: 'gaia-cli',
        refresh_token: 'r',
      }).success,
    ).to.equal(false);
    expect(
      oauth.TokenRequestSchema.safeParse({ grant_type: 'refresh_token', client_id: 'gaia-cli', refresh_token: '' })
        .success,
    ).to.equal(false);
    expect(auth.DisableTotpRequestSchema.parse({ extra: true })).to.deep.equal({ extra: true });
    expect(auth.RegenerateTotpRecoveryCodesRequestSchema.parse({ extra: true })).to.deep.equal({ extra: true });
    expect(oauth.CompleteOperationAuthorizationSchema.parse({ extra: true })).to.deep.equal({});
    expect(oauth.CompleteOperationAuthorizationSchema.safeParse({ passkeyVerificationToken: '' }).success).to.equal(
      false,
    );
  });

  it('documents optional bodies where handlers default absent input to an empty envelope', () => {
    const optional: Array<[HttpApiContract, string, 'post' | 'delete']> = [
      [authHttpContract, '/passkeys/login/start', 'post'],
      [authHttpContract, '/totp/recovery-codes/regenerate', 'post'],
      [authHttpContract, '/logout', 'post'],
      [oauthHttpContract, '/operation-authorizations/{id}/complete', 'post'],
    ];
    for (const [contract, path, method] of optional) {
      const body = contract.paths[path][method]?.requestBody;
      expect(body && 'required' in body ? body.required : undefined, `${method} ${path}`).to.equal(false);
      expect(bodySchema(contract, path, method).safeParse({}).success, `${method} ${path}`).to.equal(true);
    }
  });

  it('retains deferred WebAuthn verification while documenting precise credential payloads', () => {
    const inputs: Array<[string, z.ZodObject<Record<string, z.ZodType>>]> = [
      ['/passkeys/login/complete', auth.CompletePasskeyLoginRequestSchema],
      ['/passkeys/enrollment/complete', auth.CompletePasskeyEnrollmentRequestSchema],
      ['/passkeys/account-access/complete', auth.CompleteHostedPasskeyAccountAccessRequestSchema],
      ['/passkeys/step-up/complete', auth.CompletePasskeyStepUpRequestSchema],
    ];
    for (const [path, live] of inputs) {
      const documented = bodySchema(authHttpContract, path) as z.ZodObject<Record<string, z.ZodType>>;
      expect(live.shape.response.safeParse('verified later').success, path).to.equal(true);
      expect(documented.shape.response.safeParse('verified later').success, path).to.equal(false);
      for (const [field, schema] of Object.entries(live.shape)) {
        if (field !== 'response') expect(documented.shape[field], `${path} ${field}`).to.equal(schema);
      }
    }
  });
});
