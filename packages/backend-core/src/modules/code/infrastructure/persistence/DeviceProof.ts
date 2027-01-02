import { createPublicKey, randomBytes, verify, type KeyObject } from 'node:crypto';
import { CodeError, requireCode } from '../../domain/Session.js';

export function signingKey(raw: string): KeyObject {
  const key = Buffer.from(raw, 'base64url');
  requireCode(key.length === 65 && key[0] === 4 && key.toString('base64url') === raw);
  try {
    return createPublicKey({ format: 'jwk', key: {
      kty: 'EC', crv: 'P-256',
      x: key.subarray(1, 33).toString('base64url'), y: key.subarray(33).toString('base64url'),
    } });
  } catch {
    throw new CodeError(400, 'Invalid device public key');
  }
}

// Only the active Code coordinator accepts proofs. A process restart or leadership
// change discards outstanding challenges. A client can always request a new one.
export class DeviceProof {
  private readonly pending = new Map<string, number>();
  private readonly attempts = new Map<string, number[]>();

  challenge(id: string, forget: boolean) {
    const now = Date.now();
    for (const [proof, end] of this.pending) if (end <= now) this.pending.delete(proof);
    for (const [key, uses] of this.attempts) if (uses.at(-1)! <= now - 60_000) this.attempts.delete(key);
    const times = (this.attempts.get(id) ?? []).filter(t => t > now - 60_000);
    requireCode(times.length < 20 && this.pending.size < 4096, 'Try reconnecting later', 429);
    this.attempts.set(id, [...times, now]);
    const challenge = (forget ? 'GAIA-Code-forget-v1.' : 'GAIA-Code-v1.') + id + '.' + randomBytes(32).toString('base64url');
    this.pending.set(challenge, now + 60_000);
    return { challenge };
  }

  consume(id: string, publicKey: string, body: Record<string, unknown>, forget: boolean) {
    const { challenge, signature } = body;
    const prefix = (forget ? 'GAIA-Code-forget-v1.' : 'GAIA-Code-v1.') + id + '.';
    requireCode(typeof challenge === 'string' && challenge.length <= 512 && challenge.startsWith(prefix));
    requireCode(typeof signature === 'string' && /^[\w-]{86}$/.test(signature));
    // This single-purpose receipt can only delete this exact random registration.
    // A signed-out offline client can destroy its key before regaining connectivity.
    if (!(forget && challenge === prefix + 'offline')) {
      const expiry = this.pending.get(challenge);
      this.pending.delete(challenge);
      requireCode(expiry && expiry > Date.now(), 'Request a new device challenge', 409);
    }
    const bytes = Buffer.from(signature, 'base64url');
    requireCode(bytes.length === 64 && bytes.toString('base64url') === signature &&
      verify('sha256', Buffer.from(challenge), { key: signingKey(publicKey), dsaEncoding: 'ieee-p1363' }, bytes),
    'Device proof rejected', 401);
  }
}
