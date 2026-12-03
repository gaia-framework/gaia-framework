import { inject, injectable } from 'inversify';
import {
  decodeJwt,
  decodeProtectedHeader,
  importJWK,
  jwtVerify,
  type JWK,
  type JWTPayload,
} from 'jose';
import CoreTypes from '../../../../core/infrastructure/di/types.js';
import type { LoggerService } from '../../../../core/domain/ports/services/LoggerService.js';
import type { ConfigService } from '@gaia-framework/config';
import type { MicrosoftIdentityGateway } from '../../application/ports/MicrosoftIdentityGateway.js';
import type {
  MicrosoftIdentityFailureCode,
  MicrosoftIdentityPolicy,
  MicrosoftIdentityVerificationResult,
  MicrosoftPrincipal,
} from '../../domain/models/MicrosoftIdentity.js';
import type { AuthorizationSession } from '../../domain/models/AuthorizationSession.js';
import {
  isOrganizationTenantAllowed,
  isMicrosoftSessionAllowed,
  MICROSOFT_CONSUMER_TENANT_ID,
  resolveMicrosoftIdentityPolicy,
} from './MicrosoftIdentityPolicyResolver.js';

const MAX_CACHE_AGE_MS = 24 * 60 * 60 * 1000;
const DEFAULT_CACHE_AGE_MS = 60 * 60 * 1000;
const MAX_EMAIL_LENGTH = 320;
const GUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MICROSOFT_HOST = 'login.microsoftonline.com';
const MICROSOFT_COMMON_AUTHORITY = `https://${MICROSOFT_HOST}/common`;
const MICROSOFT_ORGANIZATIONS_AUTHORITY = `https://${MICROSOFT_HOST}/organizations`;
const MAX_SIGNING_KEYS = 64;

interface MicrosoftOpenIdConfiguration {
  issuer: string;
  jwks_uri: string;
}

interface MicrosoftSigningKey extends JWK {
  kid: string;
  issuer: string;
}

interface CachedKeySet {
  keys: readonly MicrosoftSigningKey[];
  expiresAt: number;
}

@injectable()
export class MicrosoftIdentityGatewayImpl implements MicrosoftIdentityGateway {
  readonly policy: MicrosoftIdentityPolicy;
  private readonly cachedKeySets = new Map<string, CachedKeySet>();
  private readonly keySetLoads = new Map<string, Promise<readonly MicrosoftSigningKey[]>>();

  constructor(
    @inject(CoreTypes.ConfigService) config: ConfigService,
    @inject(CoreTypes.LoggerService) private readonly logger: LoggerService,
  ) {
    this.policy = resolveMicrosoftIdentityPolicy(config);
  }

  async verifyHumanCredential(token: string): Promise<MicrosoftIdentityVerificationResult> {
    if (!this.policy.enabled || !token) return failure('msentra_invalid_credential', 401);

    try {
      const hints = this.decodeHints(token);
      const classification = this.classify(hints);
      if (!classification.ok) return classification.failure;

      const signingKey = await this.resolveSigningKey(
        hints.kid,
        classification.expectedIssuer,
        classification.metadataAuthority,
      );
      const importedKey = await importJWK(signingKey, 'RS256');
      const { payload } = await jwtVerify(token, importedKey, {
        algorithms: ['RS256'],
        audience: this.policy.appClientId,
        issuer: classification.expectedIssuer,
        clockTolerance: 30,
      });

      if (classification.accountType === 'personal' && !this.policy.enablePersonalAccounts) {
        return failure('msentra_personal_accounts_disabled', 403);
      }
      if (classification.accountType === 'organization'
        && !isOrganizationTenantAllowed(this.policy, hints.tenantId)) {
        return failure('msentra_tenant_not_allowed', 403);
      }

      const delegatedScopes = normalizeScopes(payload.scp);
      if (!this.policy.requiredDelegatedScopes.some(scope => delegatedScopes.includes(scope))) {
        return failure('msentra_delegated_scope_required', 401);
      }

      const principal = this.toPrincipal(payload, classification.accountType);
      if (!principal) return failure('msentra_invalid_credential', 401);
      return { ok: true, principal };
    } catch (error) {
      this.logger.warn('Microsoft credential verification failed', {
        provider: 'msentra',
        outcome: 'rejected',
        category: classifyVerificationError(error),
      });
      return failure('msentra_invalid_credential', 401);
    }
  }

  isSessionAllowed(session: AuthorizationSession): boolean {
    return isMicrosoftSessionAllowed(this.policy, session);
  }

  private decodeHints(token: string): { issuer: string; tenantId: string; kid: string; algorithm: string } {
    const payload = decodeJwt(token);
    const header = decodeProtectedHeader(token);
    if (typeof payload.iss !== 'string' || typeof payload.tid !== 'string'
      || typeof header.kid !== 'string' || typeof header.alg !== 'string') {
      throw new TypeError('missing_token_hint');
    }
    return {
      issuer: payload.iss,
      tenantId: payload.tid.toLowerCase(),
      kid: header.kid,
      algorithm: header.alg,
    };
  }

  private classify(hints: { issuer: string; tenantId: string; algorithm: string }):
    | {
      ok: true;
      accountType: 'organization' | 'personal';
      expectedIssuer: string;
      metadataAuthority: string;
    }
    | { ok: false; failure: MicrosoftIdentityVerificationResult & { ok: false } } {
    if (hints.algorithm !== 'RS256') return { ok: false, failure: failure('msentra_invalid_credential', 401) };
    if (hints.tenantId === MICROSOFT_CONSUMER_TENANT_ID) {
      const expectedIssuer = canonicalIssuer(MICROSOFT_CONSUMER_TENANT_ID);
      return hints.issuer === expectedIssuer
        ? { ok: true, accountType: 'personal', expectedIssuer, metadataAuthority: MICROSOFT_COMMON_AUTHORITY }
        : { ok: false, failure: failure('msentra_invalid_credential', 401) };
    }

    if (!GUID_PATTERN.test(hints.tenantId) || hints.issuer !== canonicalIssuer(hints.tenantId)) {
      return { ok: false, failure: failure('msentra_invalid_credential', 401) };
    }
    return {
      ok: true,
      accountType: 'organization',
      expectedIssuer: canonicalIssuer(hints.tenantId),
      metadataAuthority: MICROSOFT_ORGANIZATIONS_AUTHORITY,
    };
  }

  private async resolveSigningKey(
    kid: string,
    expectedIssuer: string,
    metadataAuthority: string,
  ): Promise<MicrosoftSigningKey> {
    let keys = await this.loadKeys(metadataAuthority, false);
    let match = this.findSigningKey(keys, kid, expectedIssuer);
    if (!match) {
      keys = await this.loadKeys(metadataAuthority, true);
      match = this.findSigningKey(keys, kid, expectedIssuer);
    }
    if (!match) throw new Error('unknown_signing_key');
    return match;
  }

  private findSigningKey(
    keys: readonly MicrosoftSigningKey[],
    kid: string,
    expectedIssuer: string,
  ): MicrosoftSigningKey | undefined {
    return keys.find(key => key.kid === kid
      && key.kty === 'RSA'
      && (!key.use || key.use === 'sig')
      && (!key.alg || key.alg === 'RS256')
      && signingKeyIssuerMatches(key.issuer, expectedIssuer));
  }

  private async loadKeys(
    metadataAuthority: string,
    forceRefresh: boolean,
  ): Promise<readonly MicrosoftSigningKey[]> {
    const now = Date.now();
    const cachedKeySet = this.cachedKeySets.get(metadataAuthority);
    if (!forceRefresh && cachedKeySet && cachedKeySet.expiresAt > now) return cachedKeySet.keys;

    const currentLoad = this.keySetLoads.get(metadataAuthority);
    if (currentLoad) return currentLoad;

    const load = this.fetchAndCacheKeys(metadataAuthority, cachedKeySet, now);
    this.keySetLoads.set(metadataAuthority, load);
    try {
      return await load;
    } finally {
      if (this.keySetLoads.get(metadataAuthority) === load) {
        this.keySetLoads.delete(metadataAuthority);
      }
    }
  }

  private async fetchAndCacheKeys(
    metadataAuthority: string,
    fallback: CachedKeySet | undefined,
    now: number,
  ): Promise<readonly MicrosoftSigningKey[]> {
    try {
      const metadataResponse = await fetch(`${metadataAuthority}/v2.0/.well-known/openid-configuration`, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(10_000),
      });
      if (!metadataResponse.ok) throw new Error('metadata_unavailable');
      const metadata = validateMetadata(await metadataResponse.json(), metadataAuthority);
      const keyResponse = await fetch(metadata.jwks_uri, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(10_000),
      });
      if (!keyResponse.ok) throw new Error('jwks_unavailable');
      const keys = validateKeys(await keyResponse.json());
      const cacheAge = Math.min(
        parseCacheAge(keyResponse.headers.get('cache-control'))
          ?? parseCacheAge(metadataResponse.headers.get('cache-control'))
          ?? DEFAULT_CACHE_AGE_MS,
        MAX_CACHE_AGE_MS,
      );
      this.cachedKeySets.set(metadataAuthority, { keys, expiresAt: now + cacheAge });
      return keys;
    } catch (error) {
      if (fallback && fallback.expiresAt > now) return fallback.keys;
      throw error;
    }
  }

  private toPrincipal(payload: JWTPayload, accountType: 'organization' | 'personal'): MicrosoftPrincipal | undefined {
    const tenantId = typeof payload.tid === 'string' ? payload.tid.toLowerCase() : '';
    let subjectId = '';
    if (accountType === 'organization' && typeof payload.oid === 'string') {
      subjectId = payload.oid.toLowerCase();
    } else if (accountType === 'personal' && typeof payload.sub === 'string') {
      subjectId = payload.sub;
    }
    const email = resolveEmail(payload);
    if (!email || !subjectId || (accountType === 'organization' && !GUID_PATTERN.test(subjectId))) return undefined;
    return Object.freeze({
      accountType,
      tenantId,
      subjectId,
      email,
      displayName: boundedString(payload.name, 200),
      delegatedScopes: Object.freeze(normalizeScopes(payload.scp)),
    });
  }
}

function validateMetadata(value: unknown, authority: string): MicrosoftOpenIdConfiguration {
  if (!value || typeof value !== 'object') throw new Error('invalid_metadata');
  const record = value as Record<string, unknown>;
  if (typeof record.issuer !== 'string' || typeof record.jwks_uri !== 'string') throw new Error('invalid_metadata');
  const keyUrl = new URL(record.jwks_uri);
  if (keyUrl.protocol !== 'https:' || keyUrl.hostname !== MICROSOFT_HOST
    || keyUrl.port !== '' || keyUrl.username !== '' || keyUrl.password !== ''
    || keyUrl.search !== '' || keyUrl.hash !== ''
    || !keyUrl.pathname.endsWith('/discovery/v2.0/keys')) throw new Error('invalid_jwks_uri');
  const expectedIssuer = authority.endsWith('/common') || authority.endsWith('/organizations')
    ? 'https://login.microsoftonline.com/{tenantid}/v2.0'
    : `${authority}/v2.0`;
  if (record.issuer !== expectedIssuer) throw new Error('invalid_metadata_issuer');
  return { issuer: record.issuer, jwks_uri: keyUrl.toString() };
}

function validateKeys(value: unknown): readonly MicrosoftSigningKey[] {
  if (!value || typeof value !== 'object' || !Array.isArray((value as { keys?: unknown }).keys)) {
    throw new Error('invalid_jwks');
  }
  const candidates = (value as { keys: unknown[] }).keys;
  if (candidates.length === 0 || candidates.length > MAX_SIGNING_KEYS) throw new Error('invalid_jwks');
  return candidates.map(candidate => {
    if (!candidate || typeof candidate !== 'object') throw new Error('invalid_jwk');
    const key = candidate as Record<string, unknown>;
    if (typeof key.kid !== 'string' || key.kid.length === 0 || key.kid.length > 256
      || typeof key.issuer !== 'string' || key.issuer.length > 256) throw new Error('invalid_jwk');
    return key as unknown as MicrosoftSigningKey;
  });
}

function signingKeyIssuerMatches(keyIssuer: string, expectedIssuer: string): boolean {
  return keyIssuer === expectedIssuer
    || keyIssuer === 'https://login.microsoftonline.com/{tenantid}/v2.0';
}

function canonicalIssuer(tenantId: string): string {
  return `https://login.microsoftonline.com/${tenantId}/v2.0`;
}

function normalizeScopes(value: unknown): string[] {
  if (typeof value !== 'string') return [];
  return [...new Set(value.split(/\s+/).map(scope => scope.trim()).filter(Boolean))];
}

function resolveEmail(payload: JWTPayload): string | undefined {
  const candidate = boundedString(payload.email, MAX_EMAIL_LENGTH)
    ?? boundedString(payload.preferred_username, MAX_EMAIL_LENGTH);
  if (!candidate || !hasEmailShape(candidate)) return undefined;
  return candidate.toLowerCase();
}

function hasEmailShape(value: string): boolean {
  if (/\s/.test(value)) return false;
  const at = value.indexOf('@');
  if (at <= 0 || at !== value.lastIndexOf('@')) return false;
  const dot = value.indexOf('.', at + 2);
  return dot > at + 1 && dot < value.length - 1;
}

function boundedString(value: unknown, maximumLength: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim();
  return normalized && normalized.length <= maximumLength ? normalized : undefined;
}

function parseCacheAge(value: string | null): number | undefined {
  const match = value?.match(/(?:^|,)\s*max-age=(\d+)/i);
  if (!match) return undefined;
  const seconds = Number(match[1]);
  return Number.isSafeInteger(seconds) && seconds >= 0 ? seconds * 1000 : undefined;
}

function failure(code: MicrosoftIdentityFailureCode, status: 401 | 403): MicrosoftIdentityVerificationResult & { ok: false } {
  return { ok: false, status, code };
}

function classifyVerificationError(error: unknown): string {
  return error instanceof Error && error.message.endsWith('_unavailable') ? 'provider_unavailable' : 'invalid_credential';
}
