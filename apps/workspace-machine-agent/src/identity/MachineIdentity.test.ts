import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPublicKey, verify } from 'node:crypto';
import { inspect } from 'node:util';
import { machineProof } from '@gaia-framework/workspace-machine-protocol';
import { ProtectedStateDirectory } from '../state/ProtectedStateDirectory.js';
import { MachineIdentity } from './MachineIdentity.js';

test('retains a machine-generated Ed25519 identity across restart and binds proofs to the selected server', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-machine-identity-'));
  try {
    const identity = await MachineIdentity.loadOrCreate(new ProtectedStateDirectory(directory));
    const restarted = await MachineIdentity.loadOrCreate(new ProtectedStateDirectory(directory));
    assert.equal(identity.machineId, restarted.machineId); assert.equal(identity.publicKey, restarted.publicKey);
    assert(!JSON.stringify(identity).includes('PRIVATE KEY'));
    assert(!inspect(identity).includes('PRIVATE KEY'));
    const challenge = { nonce: 'a'.repeat(64), serverAudience: 'wss://control.example/machines', expiresAt: new Date(Date.now() + 15_000).toISOString() };
    const signature = restarted.proof(challenge, challenge.serverAudience, 'authenticate');
    const bytes = machineProof({ purpose: 'authenticate', audience: challenge.serverAudience, nonce: challenge.nonce,
      machineId: identity.machineId, publicKey: identity.publicKey });
    assert(verify(null, bytes, createPublicKey({ format: 'jwk', key: { kty: 'OKP', crv: 'Ed25519', x: identity.publicKey } }), Buffer.from(signature, 'base64url')));
    assert.throws(() => identity.proof(challenge, 'wss://other.example', 'authenticate'), /invalid/);
    assert.throws(() => identity.proof({ ...challenge, expiresAt: new Date(0).toISOString() }, challenge.serverAudience, 'authenticate'), /expired/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('preserves both sides of an interrupted rotation and commits only a prepared replacement', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-machine-identity-'));
  try {
    const state = new ProtectedStateDirectory(directory), active = await MachineIdentity.loadOrCreate(state);
    const [pending, duplicate] = await Promise.all([active.prepareRotation(), active.prepareRotation()]);
    assert.equal(pending.publicKey, duplicate.publicKey);
    const restarted = await MachineIdentity.loadOrCreate(new ProtectedStateDirectory(directory));
    assert.equal(restarted.publicKey, active.publicKey);
    assert.equal((await restarted.prepareRotation()).publicKey, pending.publicKey);
    await restarted.commitRotation(pending);
    assert.equal((await MachineIdentity.loadOrCreate(state)).publicKey, pending.publicKey);
    assert.equal(pending.machineId, active.machineId); assert.notEqual(pending.publicKey, active.publicKey);
    const rotated = await MachineIdentity.loadOrCreate(state);
    assert.equal(await rotated.pendingRotation(), undefined);
    assert.notEqual((await rotated.prepareRotation()).publicKey, rotated.publicKey);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('refuses malformed persisted identity without echoing private contents', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-machine-identity-'));
  try {
    await MachineIdentity.loadOrCreate(new ProtectedStateDirectory(directory));
    await writeFile(join(directory, 'identity', 'machine.json'), '{PRIVATE_TEST_CONTENT');
    await assert.rejects(MachineIdentity.loadOrCreate(new ProtectedStateDirectory(directory)), error =>
      error instanceof Error && error.message === 'Machine identity state is invalid' && !String(error.stack).includes('PRIVATE_TEST_CONTENT'));
  } finally { await rm(directory, { recursive: true, force: true }); }
});
