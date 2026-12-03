import { expect } from 'chai';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import sinon from 'sinon';
import type { ConfigService } from '@gaia-framework/config';
import type { LoggerService } from '../../../../core/domain/ports/services/LoggerService.js';
import { MicrosoftIdentityGatewayImpl } from './MicrosoftIdentityGatewayImpl.js';
import { MICROSOFT_CONSUMER_TENANT_ID } from './MicrosoftIdentityPolicyResolver.js';

const APP_TENANT = '11111111-1111-1111-1111-111111111111';
const ALLOWED_TENANT = '22222222-2222-2222-2222-222222222222';
const OTHER_TENANT = '33333333-3333-3333-3333-333333333333';
const USER_ID = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const AUDIENCE = 'gaia-api';

describe('MicrosoftIdentityGatewayImpl', () => {
  let sandbox: sinon.SinonSandbox;
  let privateKey: Parameters<SignJWT['sign']>[0];
  let publicJwk: Record<string, unknown>;

  beforeEach(async () => {
    sandbox = sinon.createSandbox();
    const pair = await generateKeyPair('RS256');
    privateKey = pair.privateKey;
    publicJwk = {
      ...await exportJWK(pair.publicKey),
      kid: 'test-key',
      use: 'sig',
      alg: 'RS256',
      issuer: 'https://login.microsoftonline.com/{tenantid}/v2.0',
    };
  });

  afterEach(() => sandbox.restore());

  it('verifies an allowed organizational delegated-user token', async () => {
    stubMicrosoftDiscovery('organizations');
    const gateway = createGateway('allowlist', [ALLOWED_TENANT]);
    const result = await gateway.verifyHumanCredential(await token(ALLOWED_TENANT));

    expect(result).to.deep.include({ ok: true });
    if (result.ok) {
      expect(result.principal).to.deep.include({
        accountType: 'organization',
        tenantId: ALLOWED_TENANT,
        subjectId: USER_ID,
        email: 'person@example.com',
      });
      expect(result.principal.delegatedScopes).to.deep.equal(['api.access']);
    }
  });

  it('does not implicitly accept the app-registration tenant in allowlist mode', async () => {
    stubMicrosoftDiscovery('organizations');
    const gateway = createGateway('allowlist', [ALLOWED_TENANT]);
    const result = await gateway.verifyHumanCredential(await token(APP_TENANT));

    expect(result).to.deep.equal({ ok: false, status: 403, code: 'msentra_tenant_not_allowed' });
  });

  it('accepts any signed organizational tenant only in any-organization mode', async () => {
    stubMicrosoftDiscovery('organizations');
    const gateway = createGateway('any_organization');
    expect((await gateway.verifyHumanCredential(await token(OTHER_TENANT))).ok).to.equal(true);
  });

  it('accepts the app-registration tenant only in single mode', async () => {
    const fetchStub = stubMicrosoftDiscovery('organizations');
    const gateway = createGateway('single');

    expect((await gateway.verifyHumanCredential(await token(APP_TENANT))).ok).to.equal(true);
    expect(await gateway.verifyHumanCredential(await token(OTHER_TENANT)))
      .to.deep.equal({ ok: false, status: 403, code: 'msentra_tenant_not_allowed' });
    expect(fetchStub.firstCall.args[0]).to.equal(
      'https://login.microsoftonline.com/organizations/v2.0/.well-known/openid-configuration',
    );
  });

  it('normalizes a personal principal with its application-scoped subject', async () => {
    stubMicrosoftDiscovery('common');
    const gateway = createGateway('single', [], true);
    const result = await gateway.verifyHumanCredential(await token(MICROSOFT_CONSUMER_TENANT_ID, {
      sub: 'consumer-application-subject',
      oid: USER_ID,
    }));

    expect(result.ok).to.equal(true);
    if (result.ok) {
      expect(result.principal).to.deep.include({
        accountType: 'personal',
        tenantId: MICROSOFT_CONSUMER_TENANT_ID,
        subjectId: 'consumer-application-subject',
      });
    }
  });

  it('rejects role-only credentials and wrong delegated scopes', async () => {
    stubMicrosoftDiscovery('organizations');
    const gateway = createGateway('single');

    expect(await gateway.verifyHumanCredential(await token(APP_TENANT, { roles: ['Api.Access'], scp: undefined })))
      .to.deep.equal({ ok: false, status: 401, code: 'msentra_delegated_scope_required' });
    expect(await gateway.verifyHumanCredential(await token(APP_TENANT, { scp: 'other.scope' })))
      .to.deep.equal({ ok: false, status: 401, code: 'msentra_delegated_scope_required' });
  });

  it('cryptographically verifies a personal token before applying the personal-account switch', async () => {
    const fetchStub = stubMicrosoftDiscovery('common');
    const gateway = createGateway('single', [], false);
    const result = await gateway.verifyHumanCredential(await token(MICROSOFT_CONSUMER_TENANT_ID, {
      oid: undefined,
      sub: 'consumer-subject',
    }));

    expect(fetchStub.callCount).to.be.greaterThan(0);
    expect(result).to.deep.equal({ ok: false, status: 403, code: 'msentra_personal_accounts_disabled' });
  });

  it('keeps organizational and personal metadata caches isolated', async () => {
    const fetchStub = sandbox.stub(globalThis, 'fetch');
    fetchStub.onCall(0).resolves(jsonResponse({
      issuer: 'https://login.microsoftonline.com/{tenantid}/v2.0',
      jwks_uri: 'https://login.microsoftonline.com/organizations/discovery/v2.0/keys',
    }));
    fetchStub.onCall(1).resolves(jsonResponse({ keys: [publicJwk] }));
    fetchStub.onCall(2).resolves(jsonResponse({
      issuer: 'https://login.microsoftonline.com/{tenantid}/v2.0',
      jwks_uri: 'https://login.microsoftonline.com/common/discovery/v2.0/keys',
    }));
    fetchStub.onCall(3).resolves(jsonResponse({ keys: [publicJwk] }));
    const gateway = createGateway('any_organization', [], true);

    expect((await gateway.verifyHumanCredential(await token(ALLOWED_TENANT))).ok).to.equal(true);
    expect((await gateway.verifyHumanCredential(await token(MICROSOFT_CONSUMER_TENANT_ID, {
      oid: undefined,
      sub: 'consumer-subject',
    }))).ok).to.equal(true);
    expect(fetchStub.getCalls().map(call => call.args[0])).to.deep.equal([
      'https://login.microsoftonline.com/organizations/v2.0/.well-known/openid-configuration',
      'https://login.microsoftonline.com/organizations/discovery/v2.0/keys',
      'https://login.microsoftonline.com/common/v2.0/.well-known/openid-configuration',
      'https://login.microsoftonline.com/common/discovery/v2.0/keys',
    ]);
  });

  it('rejects issuer substitution and signing-key issuer substitution', async () => {
    stubMicrosoftDiscovery('organizations');
    const gateway = createGateway('any_organization');
    const substitutedIssuerToken = await token(ALLOWED_TENANT, {
      iss: `https://login.microsoftonline.com/${OTHER_TENANT}/v2.0`,
    });
    expect((await gateway.verifyHumanCredential(substitutedIssuerToken)).ok).to.equal(false);

    sandbox.restore();
    sandbox = sinon.createSandbox();
    publicJwk.issuer = `https://login.microsoftonline.com/${OTHER_TENANT}/v2.0`;
    stubMicrosoftDiscovery('organizations');
    expect((await createGateway('any_organization').verifyHumanCredential(await token(ALLOWED_TENANT))).ok).to.equal(false);
  });

  it('rejects wrong audiences, expired tokens, malformed tenants, and algorithm confusion', async () => {
    stubMicrosoftDiscovery('organizations');
    const gateway = createGateway('any_organization');
    const now = Math.floor(Date.now() / 1000);
    const rs512Pair = await generateKeyPair('RS512');

    expect((await gateway.verifyHumanCredential(await token(ALLOWED_TENANT, { aud: 'other-api' }))).ok).to.equal(false);
    expect((await gateway.verifyHumanCredential(await token(ALLOWED_TENANT, { exp: now - 60 }))).ok).to.equal(false);
    expect((await gateway.verifyHumanCredential(await token('not-a-tenant'))).ok).to.equal(false);
    expect((await gateway.verifyHumanCredential(await token(ALLOWED_TENANT, {}, {
      alg: 'RS512',
      key: rs512Pair.privateKey,
    }))).ok).to.equal(false);
  });

  it('refreshes metadata and keys once when a new signing key appears', async () => {
    const rotatedPair = await generateKeyPair('RS256');
    const rotatedJwk = {
      ...await exportJWK(rotatedPair.publicKey),
      kid: 'rotated-key',
      use: 'sig',
      alg: 'RS256',
      issuer: 'https://login.microsoftonline.com/{tenantid}/v2.0',
    };
    const metadata = {
      issuer: 'https://login.microsoftonline.com/{tenantid}/v2.0',
      jwks_uri: 'https://login.microsoftonline.com/common/discovery/v2.0/keys',
    };
    const fetchStub = sandbox.stub(globalThis, 'fetch');
    fetchStub.onCall(0).resolves(jsonResponse(metadata));
    fetchStub.onCall(1).resolves(jsonResponse({ keys: [publicJwk] }));
    fetchStub.onCall(2).resolves(jsonResponse(metadata));
    fetchStub.onCall(3).resolves(jsonResponse({ keys: [rotatedJwk] }));

    const result = await createGateway('any_organization').verifyHumanCredential(
      await token(ALLOWED_TENANT, {}, { key: rotatedPair.privateKey, kid: 'rotated-key' }),
    );

    expect(result.ok).to.equal(true);
    expect(fetchStub.callCount).to.equal(4);
  });

  it('uses an unexpired cached key set during discovery outages and fails closed after expiry', async () => {
    const fetchStub = stubMicrosoftDiscovery('organizations');
    const gateway = createGateway('any_organization');
    const now = Date.now();
    const longLivedToken = await token(ALLOWED_TENANT, { exp: Math.floor(now / 1000) + 86_400 });
    expect((await gateway.verifyHumanCredential(longLivedToken)).ok).to.equal(true);

    fetchStub.resetHistory();
    fetchStub.rejects(new Error('offline'));
    expect((await gateway.verifyHumanCredential(longLivedToken)).ok).to.equal(true);
    expect(fetchStub.callCount).to.equal(0);

    sandbox.stub(Date, 'now').returns(now + 3_700_000);
    expect((await gateway.verifyHumanCredential(longLivedToken)).ok).to.equal(false);
    expect(fetchStub.callCount).to.equal(1);
  });

  it('rejects noncanonical JWKS URLs before requesting keys', async () => {
    const fetchStub = sandbox.stub(globalThis, 'fetch').resolves(jsonResponse({
      issuer: 'https://login.microsoftonline.com/{tenantid}/v2.0',
      jwks_uri: 'https://login.microsoftonline.com/common/discovery/v2.0/keys?redirect=example',
    }));

    expect((await createGateway('any_organization').verifyHumanCredential(await token(ALLOWED_TENANT))).ok)
      .to.equal(false);
    expect(fetchStub.callCount).to.equal(1);
  });

  function createGateway(
    mode: 'single' | 'allowlist' | 'any_organization',
    allowedTenantIds: string[] = [],
    enablePersonalAccounts = false,
  ): MicrosoftIdentityGatewayImpl {
    return new MicrosoftIdentityGatewayImpl(config({
      gaiaAuthAzureEnabled: true,
      'auth.providers.msentra.appRegistrationTenantId': APP_TENANT,
      'auth.providers.msentra.appClientId': AUDIENCE,
      'auth.providers.msentra.organizationTenantPolicy.mode': mode,
      'auth.providers.msentra.organizationTenantPolicy.allowedTenantIds': allowedTenantIds,
      'auth.providers.msentra.enablePersonalAccounts': enablePersonalAccounts,
      'auth.providers.msentra.requiredDelegatedScopes': ['api.access'],
    }), { warn: sandbox.stub() } as unknown as LoggerService);
  }

  function stubMicrosoftDiscovery(authoritySegment: string): sinon.SinonStub {
    const issuer = authoritySegment === 'organizations' || authoritySegment === 'common'
      ? 'https://login.microsoftonline.com/{tenantid}/v2.0'
      : `https://login.microsoftonline.com/${authoritySegment}/v2.0`;
    return sandbox.stub(globalThis, 'fetch')
      .onFirstCall().resolves(jsonResponse({
        issuer,
        jwks_uri: 'https://login.microsoftonline.com/common/discovery/v2.0/keys',
      }))
      .onSecondCall().resolves(jsonResponse({ keys: [publicJwk] }));
  }

  async function token(
    tenantId: string,
    overrides: Record<string, unknown> = {},
    signing: { key?: Parameters<SignJWT['sign']>[0]; kid?: string; alg?: string } = {},
  ): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    const claims: Record<string, unknown> = {
      iss: `https://login.microsoftonline.com/${tenantId}/v2.0`,
      aud: AUDIENCE,
      tid: tenantId,
      oid: USER_ID,
      sub: 'application-subject',
      preferred_username: 'Person@Example.com',
      name: 'Example Person',
      scp: 'api.access',
      iat: now,
      nbf: now - 1,
      exp: now + 300,
      ...overrides,
    };
    for (const key of Object.keys(claims)) if (claims[key] === undefined) delete claims[key];
    return new SignJWT(claims)
      .setProtectedHeader({ alg: signing.alg ?? 'RS256', kid: signing.kid ?? 'test-key', typ: 'JWT' })
      .sign(signing.key ?? privateKey);
  }
});

function config(values: Record<string, unknown>): ConfigService {
  return {
    getOptionalBoolean: (key: string) => typeof values[key] === 'boolean' ? values[key] as boolean : undefined,
    getOptionalString: (key: string) => typeof values[key] === 'string' ? values[key] as string : undefined,
    getOptionalStringArray: (key: string) => Array.isArray(values[key]) ? values[key] as string[] : undefined,
  } as unknown as ConfigService;
}

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { 'content-type': 'application/json', 'cache-control': 'max-age=3600' },
  });
}
