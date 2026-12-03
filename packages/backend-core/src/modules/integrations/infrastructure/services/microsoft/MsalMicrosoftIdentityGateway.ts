import { createHash } from 'node:crypto';
import { inject, injectable } from 'inversify';
import type { ConfigService } from '@gaia-framework/config';
import {
  ConfidentialClientApplication,
  InteractionRequiredAuthError,
  type AuthenticationResult,
} from '@azure/msal-node';
import {
  createRemoteJWKSet,
  decodeJwt,
  jwtVerify,
  type JWTVerifyGetKey,
  type JSONWebKeySet,
  type JWK,
  type JWTPayload,
} from 'jose';
import { SharedTypes } from '../../../../../shared/di/types.js';
import type {
  MicrosoftAuthorization,
  MicrosoftIdentityGateway,
} from '../../../application/ports/providers/MicrosoftIdentityGateway.js';
import type { MicrosoftAccount } from '../../../domain/models/MicrosoftIntegration.js';
import { AppError } from '../../../../../shared/types/errorTypes.js';

export type MicrosoftSigningJwk = JWK & { issuer?: string };

const PERSONAL_TENANT = '9188040d-6c67-4c5b-b112-36a304b66dad';
const keys = createRemoteJWKSet(
  new URL('https://login.microsoftonline.com/common/discovery/v2.0/keys'),
);

@injectable()
export class MsalMicrosoftIdentityGateway implements MicrosoftIdentityGateway {
  constructor(@inject(SharedTypes.ConfigService) private readonly config: ConfigService) {}

  private client(): ConfidentialClientApplication {
    const tenant = this.config.getOptionalString('integrations.microsoft.tenantId') ?? 'common';
    if (!/^(common|organizations|consumers|[a-f0-9-]{36})$/i.test(tenant))
      throw new Error('Invalid Microsoft authority tenant');

    return new ConfidentialClientApplication({
      auth: {
        clientId: this.config.getString('integrations.microsoft.oauth.clientId'),
        clientSecret: this.config.getString('integrations.microsoft.oauth.clientSecret'),
        authority: `https://login.microsoftonline.com/${tenant}`,
      },
      system: {
        loggerOptions: {
          piiLoggingEnabled: false,
          loggerCallback: () => undefined,
        },
      },
    });
  }

  authorizationUrl(
    state: string,
    verifier: string,
    nonce: string,
    scopes: string[],
    loginHint?: string,
  ): Promise<string> {
    return this.client().getAuthCodeUrl({
      scopes,
      redirectUri: this.config.getString('integrations.microsoft.oauth.redirectUri'),
      state,
      nonce,
      codeChallenge: createHash('sha256').update(verifier).digest('base64url'),
      codeChallengeMethod: 'S256',
      prompt: 'select_account',
      ...(loginHint ? { loginHint } : {}),
    });
  }

  async exchangeCode(
    code: string,
    verifier: string,
    nonce: string,
    scopes: string[],
  ): Promise<MicrosoftAuthorization> {
    let client: ConfidentialClientApplication;
    let result: AuthenticationResult;

    try {
      client = this.client();

      result = await client.acquireTokenByCode({
        code,
        codeVerifier: verifier,
        nonce,
        scopes,
        redirectUri: this.config.getString('integrations.microsoft.oauth.redirectUri'),
      });
    } catch (error) {
      throw tokenExchangeFailure(error);
    }

    await this.verifyIdentity(result, nonce);

    const account = result.account!;

    return {
      tenantId: account.tenantId,
      localAccountId: account.localAccountId,
      homeAccountId: account.homeAccountId,
      username: account.username.slice(0, 320),
      displayName: account.name?.slice(0, 320),
      accountKind: account.tenantId === PERSONAL_TENANT ? 'personal' : 'organization',
      scopes: result.scopes,
      serializedCache: client.getTokenCache().serialize(),
    };
  }

  private async verifyIdentity(result: AuthenticationResult, nonce: string): Promise<void> {
    if (!result.account) throw identityFailure('microsoft_identity_account_invalid');

    await verifyMicrosoftIdentity(
      result.idToken,
      result.account,
      nonce,
      this.config.getString('integrations.microsoft.oauth.clientId'),
      keys,
      this.config.getOptionalString('integrations.microsoft.tenantId') ?? 'common',
    );
  }

  async acquire(account: MicrosoftAccount, serializedCache: string, scopes: string[]) {
    try {
      const client = this.client();
      client.getTokenCache().deserialize(serializedCache);

      const cached = await client.getTokenCache().getAccountByHomeId(account.homeAccountId);
      if (
        !cached ||
        cached.tenantId !== account.tenantId ||
        cached.localAccountId !== account.localAccountId
      )
        throw reconnect();

      const result = await client.acquireTokenSilent({
        account: cached,
        scopes,
      });
      if (!result.accessToken || result.account?.homeAccountId !== account.homeAccountId)
        throw reconnect();

      return {
        accessToken: result.accessToken,
        scopes: result.scopes,
        serializedCache: client.getTokenCache().serialize(),
      };
    } catch (error) {
      if (error instanceof InteractionRequiredAuthError) throw reconnect();
      if (error instanceof AppError && error.code === 'microsoft_reconnect_required')
        throw reconnect();

      // MSAL errors can contain provider descriptions and account/cache details.
      throw new AppError(502, 'Microsoft authorization is temporarily unavailable. Try again.', {
        code: 'microsoft_token_acquisition_failed',
      });
    }
  }
}

function reconnect(): AppError {
  return new AppError(403, 'Reconnect Microsoft to continue.', {
    code: 'microsoft_reconnect_required',
  });
}

export async function verifyMicrosoftIdentity(
  token: string,
  account: { tenantId: string; localAccountId: string },
  nonce: string,
  clientId: string,
  verificationKeys: JWTVerifyGetKey & {
    jwks: () => JSONWebKeySet | undefined;
  } = keys,
  authorityTenant = 'common',
): Promise<void> {
  let tenant: unknown;

  try {
    tenant = decodeJwt(token).tid;
  } catch {
    throw identityFailure('microsoft_identity_token_invalid');
  }
  if (typeof tenant !== 'string' || !/^[a-f0-9-]{36}$/i.test(tenant))
    throw identityFailure('microsoft_identity_tenant_invalid');

  validateAuthorityTenant(tenant, authorityTenant);
  const issuer = `https://login.microsoftonline.com/${tenant}/v2.0`;
  const scopedKeys: JWTVerifyGetKey = async (header, input) => {
    const key = await verificationKeys(header, input);

    const matching = verificationKeys
      .jwks()
      ?.keys.filter(
        (candidate) =>
          candidate.kid === header.kid &&
          candidate.kty === 'RSA' &&
          (!candidate.use || candidate.use === 'sig') &&
          (!candidate.alg || candidate.alg === header.alg),
      );
    const selected: MicrosoftSigningJwk | undefined =
      matching?.length === 1 ? matching[0] : undefined;
    const keyIssuer = selected?.issuer;

    if (typeof keyIssuer !== 'string' || keyIssuer.replace(/\{tenantid\}/gi, tenant) !== issuer) {
      throw identityFailure('microsoft_identity_key_issuer_invalid');
    }

    return key;
  };
  let payload: JWTPayload;

  try {
    ({ payload } = await jwtVerify(token, scopedKeys, {
      algorithms: ['RS256'],
      audience: clientId,
      issuer,
      requiredClaims: ['exp', 'iat', 'sub', 'tid', 'nonce'],
    }));
  } catch (error) {
    if (error instanceof AppError) throw error;

    const code = safeErrorCode(error, 'code');
    const failures = new Map([
      ['ERR_JWKS_TIMEOUT', 'microsoft_identity_keys_unavailable'],
      ['ERR_JWKS_NO_MATCHING_KEY', 'microsoft_identity_key_unavailable'],
      ['ERR_JWS_SIGNATURE_VERIFICATION_FAILED', 'microsoft_identity_signature_invalid'],
      ['ERR_JWT_EXPIRED', 'microsoft_identity_token_expired'],
      ['ERR_JWT_CLAIM_VALIDATION_FAILED', 'microsoft_identity_claims_invalid'],
    ]);
    throw identityFailure(failures.get(code) ?? 'microsoft_identity_verification_failed');
  }
  if (payload.nonce !== nonce) throw identityFailure('microsoft_identity_nonce_invalid');
  if (account.tenantId !== tenant || account.localAccountId !== (payload.oid ?? payload.sub))
    throw identityFailure('microsoft_identity_account_invalid');
}

function validateAuthorityTenant(tenant: string, authority: string): void {
  const selected = authority.toLowerCase();
  if (selected === 'common') return;
  if (selected === 'organizations' && tenant.toLowerCase() !== PERSONAL_TENANT) return;
  if (selected === 'consumers' && tenant.toLowerCase() === PERSONAL_TENANT) return;
  if (selected === tenant.toLowerCase()) return;

  throw identityFailure('microsoft_identity_authority_invalid');
}

function identityFailure(code: string): AppError {
  return new AppError(502, 'Microsoft identity verification failed. Start the connection again.', {
    code,
  });
}

function safeErrorCode(error: unknown, field: string): string {
  if (!error || typeof error !== 'object' || !(field in error)) return '';

  const value = Reflect.get(error, field);

  return typeof value === 'string' ? value : '';
}

function tokenExchangeFailure(error: unknown): AppError {
  const failures = new Map([
    ['invalid_client', 'microsoft_token_exchange_client_rejected'],
    ['invalid_grant', 'microsoft_token_exchange_grant_rejected'],
    ['invalid_scope', 'microsoft_token_exchange_scope_rejected'],
    ['nonce_mismatch', 'microsoft_token_exchange_nonce_invalid'],
    ['endpoints_resolution_error', 'microsoft_token_exchange_authority_unavailable'],
    ['network_error', 'microsoft_token_exchange_network_failed'],
  ]);
  const code = failures.get(safeErrorCode(error, 'errorCode')) ?? 'microsoft_token_exchange_failed';
  // Never retain upstream descriptions, request bodies, tokens or exception causes.
  return new AppError(502, 'Microsoft token exchange failed. Start the connection again.', {
    code,
  });
}
