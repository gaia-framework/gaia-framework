import { inject, injectable } from 'inversify';
import { z } from 'zod';
import { SharedTypes } from '../../../../../shared/di/types.js';
import type { TokenService } from '../../../../../shared/interfaces/TokenService.js';
import type { HumanSocketAuthority, SocketRenewalBinding, SocketRenewalSigner } from '../../../../../shared/types/WebSocketRenewal.js';

const audience = 'gaia-websocket-renewal';
const authoritySchema = z.object({
  userId: z.string().min(1),
  sessionId: z.string().min(1),
  clientId: z.string().min(1),
  sessionVersion: z.number().int().nonnegative(),
  expiresAt: z.number().int().positive(),
}).strict();
const bindingSchema = z.object({
  connectionId: z.string().min(1),
  route: z.string().min(1),
  revision: z.number().int().nonnegative(),
  nonce: z.string().min(1),
  authority: authoritySchema,
}).strict();

/** Signs connection proofs. Existing HTTP/socket authentication validates live session authority. */
@injectable()
export class WebSocketRenewalService implements SocketRenewalSigner {
  constructor(@inject(SharedTypes.TokenService) private readonly tokens: TokenService) {}

  challenge(binding: SocketRenewalBinding): string {
    const seconds = Math.floor((binding.authority.expiresAt - Date.now()) / 1000);

    if (seconds <= 0)
      throw new Error('Socket authority expired');

    return this.tokens.generateBearerToken({
      sub: binding.authority.userId,
      aud: audience,
      token_use: 'websocket_challenge',
      binding
    }, seconds).token;
  }

  issue(challenge: string, authority: HumanSocketAuthority): { grant: string; expiresAt: number } {
    const claims = this.read(challenge, 'websocket_challenge');
    const binding = bindingSchema.parse(claims.binding);
    this.sameIdentity(binding.authority, authority);

    if (authority.expiresAt <= Date.now() || authority.expiresAt <= binding.authority.expiresAt) {
      throw new Error('A refreshed access credential is required');
    }

    const seconds = Math.min(60, Math.floor((authority.expiresAt - Date.now()) / 1000));
    const result = this.tokens.generateBearerToken({
      sub: authority.userId,
      aud: audience,
      token_use: 'websocket_renewal',
      binding,
      authority
    }, seconds);

    return { grant: result.token, expiresAt: result.expiresAt.getTime() };
  }

  accept(grant: string, expected: SocketRenewalBinding) {
    const claims = this.read(grant, 'websocket_renewal');
    const binding = bindingSchema.parse(claims.binding);
    const authority = authoritySchema.parse(claims.authority);

    if (binding.connectionId !== expected.connectionId || binding.route !== expected.route
      || binding.revision !== expected.revision || binding.nonce !== expected.nonce
      || binding.authority.expiresAt !== expected.authority.expiresAt)
      throw new Error('Socket grant does not match');

    this.sameIdentity(binding.authority, expected.authority);
    this.sameIdentity(authority, expected.authority);

    if (authority.expiresAt <= Date.now() || authority.expiresAt <= expected.authority.expiresAt) {
      throw new Error('Socket grant does not renew authority');
    }

    return { authority, revision: binding.revision, nonce: binding.nonce };
  }

  private read(token: string, purpose: string) {
    if (typeof token !== 'string' || token.length > 12_000)
      throw new Error('Invalid socket proof');

    const result = this.tokens.validateBearerToken(token);
    const claims = result.decoded;

    if (!result.isValid || !claims || claims.aud !== audience || claims.token_use !== purpose
      || typeof claims.exp !== 'number' || claims.exp * 1000 <= Date.now())
      throw new Error('Invalid socket proof');

    return claims;
  }

  private sameIdentity(left: HumanSocketAuthority, right: HumanSocketAuthority) {
    if (left.userId !== right.userId || left.sessionId !== right.sessionId
      || left.clientId !== right.clientId || left.sessionVersion !== right.sessionVersion) {
      throw new Error('Socket authority cannot change identity');
    }
  }
}
