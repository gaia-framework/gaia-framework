import { createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, sign, type KeyObject } from 'node:crypto';
import { IdentitySchema, machineProof } from '@gaia-framework/workspace-machine-protocol';
import { ProtectedStateDirectory } from '../state/ProtectedStateDirectory.js';
import { ExistingProtectedState } from '../state/ExistingProtectedState.js';

interface StoredIdentity { version: 1; machineId: string; publicKey: string; privateKey: string }
export interface IdentityChallenge { nonce: string; serverAudience: string; expiresAt: string }

export class MachineIdentity {
  private rotation?: Promise<MachineIdentity>;
  readonly #key: KeyObject;
  readonly #stored: StoredIdentity;
  readonly #state: ProtectedStateDirectory;

  private constructor(
    readonly machineId: string,
    readonly publicKey: string,
    key: KeyObject,
    stored: StoredIdentity,
    state: ProtectedStateDirectory,
  ) {
    this.#key = key;
    this.#stored = stored;
    this.#state = state;
  }

  static async loadOrCreate(state: ProtectedStateDirectory): Promise<MachineIdentity> {
    await state.initialize();
    const existing = await state.read('identity', 'machine.json');
    if (existing) return this.parse(existing, state);
    const identity = this.generate(state);
    if (await state.create('identity', 'machine.json', JSON.stringify(identity.#stored))) return identity;
    const saved = await state.read('identity', 'machine.json');
    if (!saved) throw new Error('Machine identity state is unavailable');

    return this.parse(saved, state);
  }

  /** Operator observation only; never initialize state or generate a replacement identity. */
  static async loadExisting(state: ProtectedStateDirectory): Promise<MachineIdentity> {
    return this.parse(await new ExistingProtectedState(state.root).read('identity', 'machine.json'), state);
  }

  proof(challenge: IdentityChallenge, expectedAudience: string, purpose: 'enroll' | 'authenticate' | 'rotate',
    options: { enrollmentTokenHash?: string; newPublicKey?: string } = {}): string {
    if (challenge.serverAudience !== expectedAudience || !Number.isFinite(Date.parse(challenge.expiresAt))
      || Date.parse(challenge.expiresAt) <= Date.now() || !/^[a-f0-9]{64}$/.test(challenge.nonce)) throw new Error('Machine challenge is invalid or expired');
    const bytes = machineProof({ purpose, audience: expectedAudience, nonce: challenge.nonce,
      machineId: this.machineId, publicKey: this.publicKey, ...options });
    return sign(null, bytes, this.#key).toString('base64url');
  }

  prepareRotation(): Promise<MachineIdentity> {
    this.rotation ??= this.prepareRotationOnce().finally(() => { this.rotation = undefined; });
    return this.rotation;
  }

  private async prepareRotationOnce(): Promise<MachineIdentity> {
    const pending = await this.pendingRotation();
    if (pending) return pending;
    const replacement = MachineIdentity.generate(this.#state, this.machineId);
    await this.#state.replace('identity', 'pending-machine.json', JSON.stringify(replacement.#stored));
    return replacement;
  }

  async pendingRotation(): Promise<MachineIdentity | undefined> {
    const saved = await this.#state.read('identity', 'pending-machine.json');
    if (!saved) return undefined;
    const pending = MachineIdentity.parse(saved, this.#state);
    if (pending.machineId !== this.machineId) throw new Error('Machine rotation identity mismatch');
    return pending.publicKey === this.publicKey ? undefined : pending;
  }

  async rotationProofs(challenge: IdentityChallenge, expectedAudience: string) {
    const replacement = await this.prepareRotation();
    const signature = this.proof(challenge, expectedAudience, 'rotate', { newPublicKey: replacement.publicKey });
    const bytes = machineProof({ purpose: 'rotate', audience: expectedAudience, nonce: challenge.nonce,
      machineId: this.machineId, publicKey: this.publicKey, newPublicKey: replacement.publicKey });
    return { replacement, signature, newSignature: sign(null, bytes, replacement.#key).toString('base64url') };
  }

  toJSON() { return { machineId: this.machineId, publicKey: this.publicKey }; }

  /** Called only after the server proves acceptance using the replacement key. */
  async commitRotation(replacement: MachineIdentity): Promise<void> {
    if (replacement.machineId !== this.machineId) throw new Error('Machine rotation identity mismatch');
    const pending = await this.#state.read('identity', 'pending-machine.json');
    if (!pending || MachineIdentity.parse(pending, this.#state).publicKey !== replacement.publicKey) throw new Error('Machine rotation was not prepared');
    await this.#state.replace('identity', 'machine.json', JSON.stringify(replacement.#stored));
    // Retain the prepared record until a later explicit rotation begins; it contains no usable old key.
  }

  private static generate(state: ProtectedStateDirectory, machineId: string = randomUUID()): MachineIdentity {
    const keys = generateKeyPairSync('ed25519');
    const publicKey = keys.publicKey.export({ format: 'jwk' }).x!;
    const stored: StoredIdentity = { version: 1, machineId, publicKey,
      privateKey: keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() };
    return new MachineIdentity(machineId, publicKey, keys.privateKey, stored, state);
  }

  private static parse(contents: string, state: ProtectedStateDirectory): MachineIdentity {
    try {
      const value = storedIdentityFields(JSON.parse(contents));
      const machineId = IdentitySchema.parse(value.machineId);
      const key = createPrivateKey(value.privateKey);
      if (key.asymmetricKeyType !== 'ed25519' || createPublicKey(key).export({ format: 'jwk' }).x !== value.publicKey) throw new Error('Invalid identity key');
      const stored: StoredIdentity = { version: 1, machineId, publicKey: value.publicKey, privateKey: value.privateKey };
      return new MachineIdentity(machineId, stored.publicKey, key, stored, state);
    } catch {
      // Do not forward JSON/PEM parsing errors, which can contain excerpts of private state.
      throw new Error('Machine identity state is invalid');
    }
  }
}

function storedIdentityFields(value: unknown): { machineId: unknown; publicKey: string; privateKey: string } {
  if (!value || typeof value !== 'object' || !('version' in value) || value.version !== 1
    || !('machineId' in value) || !('publicKey' in value) || !('privateKey' in value)
    || typeof value.publicKey !== 'string' || typeof value.privateKey !== 'string') throw new Error('Invalid identity');
  return { machineId: value.machineId, publicKey: value.publicKey, privateKey: value.privateKey };
}
